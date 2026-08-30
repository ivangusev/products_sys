import fs from "fs";
import path from "path";
import { ColorVariant, ImageKind, ImageTag } from "../../src/types.js";

// Every OpenAI call the enrichment pipeline makes.
//
// Plain fetch rather than an SDK: the project already avoids provider SDKs (it
// dropped @google/genai for the same reason), and these are a handful of requests
// against a stable endpoint.
//
// Two endpoints, deliberately:
//
//   /v1/responses      research only. It is the only call that needs the
//                      web_search tool and a strict JSON schema, which is what
//                      the Responses API is for.
//
//   /v1/images/edits   every image call. These used to go through /v1/responses
//                      too, with image_generation as a tool - which meant a
//                      reasoning model read the photo, thought about it, and only
//                      then invoked the image model. That is two models per image
//                      and the photo billed twice as input, to decide nothing:
//                      the prompts below are fully written before the call. Going
//                      direct removes a whole model from the critical path.

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const OPENAI_IMAGE_EDITS_URL = "https://api.openai.com/v1/images/edits";

/**
 * Render quality for every generated image.
 *
 * "high" was the single largest contributor to run time - it roughly quadruples
 * render latency over "medium" for output that is then downsampled into a
 * 1600x1600 JPEG anyway. If a specific image type turns out to need the detail,
 * raise it there rather than globally.
 */
const IMAGE_QUALITY = "medium";

/** Square, because normalizeToSquare pads everything to a square regardless. */
const IMAGE_SIZE = "1024x1024";

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

// OpenAI rejects oversized images, and base64 inflates a file by ~33%. Fail with
// something readable rather than shipping 25MB and getting an opaque API error.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export class OpenAiError extends Error {}

// ---------------------------------------------------------------------------
// Image kinds
// ---------------------------------------------------------------------------

/**
 * Whether a generated image is expected to carry Hebrew copy.
 *
 * Derived from the briefs in KIND_BRIEFS rather than by inspecting the finished
 * picture: the brief is the instruction we send, so it is the thing that decides.
 * Reading it back off the image would mean an extra vision call per generated
 * image to re-learn what we specified.
 *
 * Only 'feature', 'nasbanner', 'product_use', 'lifestyle' and (conditionally)
 * 'color' are produced now; size/installation remain so old rows still resolve a
 * tag. Keep this in step with KIND_BRIEFS.
 *
 * 'color' is false: a colour grid carries nothing but cell numbers, which are
 * bare digits rather than copy, so none of the Hebrew banner styling applies to
 * it - it builds its own prompt entirely (buildColorGridPrompt).
 */
const KIND_HAS_TEXT: Record<ImageKind, boolean> = {
  main: false,
  lifestyle: false,
  product_use: false,
  feature: true, // headline + callout labels
  nasbanner: true, // headline + subtitle + call-to-action button
  size: true,
  color: false,
  installation: true,
};

/**
 * The categorization tag a generated image gets: one that carries copy is a
 * banner, one that is purely a scene is lifestyle.
 *
 * The colour grid is neither - it is the one image on a listing whose job is to
 * show the range of finishes, and it is what the "color grid" tag exists for, so
 * it is named explicitly rather than falling through the copy/scene split.
 */
export const tagForGeneratedKind = (kind: ImageKind): ImageTag =>
  kind === "color" ? "color grid" : KIND_HAS_TEXT[kind] ? "banner" : "lifestyle";

// ---------------------------------------------------------------------------
// Image addressing
// ---------------------------------------------------------------------------

/**
 * Builds the public URL OpenAI will fetch the image from.
 *
 * OpenAI retrieves this from their own network, so a loopback or unset host can
 * never work. Failing here gives a usable message instead of an opaque API error.
 */
export function imageToPublicUrl(productId: number, filename: string): string {
  const base = (process.env.APP_URL || "").trim().replace(/\/$/, "");

  if (!base) {
    throw new OpenAiError(
      "Image delivery is set to URL mode but APP_URL is not configured. Set APP_URL " +
        "to a publicly reachable address, or switch Image delivery mode to Base64."
    );
  }

  let host: string;
  try {
    host = new URL(base).hostname;
  } catch {
    throw new OpenAiError(`APP_URL is not a valid URL: ${base}`);
  }

  const isLocal =
    host === "localhost" ||
    host === "::1" ||
    host.endsWith(".local") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);

  if (isLocal) {
    throw new OpenAiError(
      `APP_URL points at ${host}, which OpenAI cannot reach from their network. ` +
        "Use a public address (or a tunnel), or switch Image delivery mode to Base64."
    );
  }

  return `${base}/uploads/${productId}/${encodeURIComponent(filename)}`;
}

/** Reads an uploaded image off disk and encodes it as a data URL. */
export function imageToDataUrl(uploadsRoot: string, productId: number, filename: string): string {
  const filePath = path.join(uploadsRoot, String(productId), filename);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new OpenAiError(`Image file is missing on disk: ${filename}`);
  }

  if (stat.size > MAX_IMAGE_BYTES) {
    throw new OpenAiError(
      `Image ${filename} is ${(stat.size / 1024 / 1024).toFixed(1)}MB, above the ` +
        `${MAX_IMAGE_BYTES / 1024 / 1024}MB limit for identification.`
    );
  }

  const mime = MIME_BY_EXT[path.extname(filename).toLowerCase()] || "image/jpeg";
  return `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export interface CallOptions {
  apiKey: string;
  signal: AbortSignal;
}

/**
 * One request to the Responses API.
 *
 * Exported so the pipeline can be exercised end to end against a stub - there is
 * no other seam where a fake transport can be injected without also faking the
 * response-parsing logic that is worth testing.
 */
export type Transport = (body: unknown, opts: CallOptions) => Promise<any>;

export const httpTransport: Transport = async (body, opts) => {
  let res: Response;
  try {
    res = await fetch(OPENAI_RESPONSES_URL, {
      method: "POST",
      signal: opts.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify(body),
    });
  } catch (err: any) {
    // Surfaced as-is so the runner can tell a cancellation from a real failure.
    if (err?.name === "AbortError") throw err;
    throw new OpenAiError(`Could not reach OpenAI: ${err.message}`);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new OpenAiError(
      `OpenAI returned ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`
    );
  }

  return res.json();
};

let transport: Transport = httpTransport;

/** Swaps the transport. Test-only; always restore the returned previous value. */
export function setTransport(next: Transport): Transport {
  const previous = transport;
  transport = next;
  return previous;
}

// ---------------------------------------------------------------------------
// Retry
// ---------------------------------------------------------------------------

/** Statuses worth trying again: rate limits and transient server faults. */
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

const MAX_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 1_000;

/**
 * An OpenAI failure that carries its HTTP status, so retry can tell a rate limit
 * from a content-policy refusal.
 */
export class OpenAiHttpError extends OpenAiError {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds from a Retry-After header, when the server sent one. */
    readonly retryAfterMs: number | null
  ) {
    super(message);
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      const err = new Error("Aborted");
      err.name = "AbortError";
      reject(err);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });

/**
 * Retries a call through rate limits and transient server errors.
 *
 * Worth having now that images go out concurrently: before this, a single 429
 * meant `generate.ts` caught the error, logged a note, and that image was
 * silently missing from the listing forever. Backoff is exponential with jitter
 * so a burst of parallel calls that all get limited does not retry in lockstep
 * and limit itself again.
 *
 * Only retries what is actually transient. A 400 or a content-policy refusal
 * fails on the first attempt - repeating it would just cost money.
 */
async function withRetry<T>(
  label: string,
  signal: AbortSignal,
  fn: () => Promise<T>
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      if (err?.name === "AbortError") throw err;

      const status = err instanceof OpenAiHttpError ? err.status : 0;
      const retryable = err instanceof OpenAiHttpError && RETRYABLE.has(status);
      if (!retryable || attempt === MAX_ATTEMPTS) throw err;

      lastError = err;

      // Honour Retry-After when given; otherwise back off exponentially.
      const backoff = err.retryAfterMs ?? BASE_BACKOFF_MS * 2 ** (attempt - 1);
      const jitter = Math.random() * 250;
      console.warn(
        `[openai] ${label} got ${status}, retrying in ${Math.round(backoff)}ms ` +
          `(attempt ${attempt}/${MAX_ATTEMPTS})`
      );
      await sleep(backoff + jitter, signal);
    }
  }

  throw lastError;
}

// ---------------------------------------------------------------------------
// Image transport
// ---------------------------------------------------------------------------

/** How an image is handed to /v1/images/edits: raw bytes plus a filename. */
export interface ImageInput {
  bytes: Buffer;
  filename: string;
}

/**
 * What one paid call cost, recorded against whatever it produced.
 *
 * durationMs is wall-clock across the whole call including rate-limit retries -
 * the number a person waiting on the run actually experiences, not the fastest
 * attempt inside it.
 */
export interface CallUsage {
  durationMs: number;
  /** total_tokens as reported by the API, or null when it reported none. */
  tokens: number | null;
}

/** Reads the usage block both the Responses and Images APIs return. */
function readUsage(body: any): number | null {
  const total = body?.usage?.total_tokens;
  return typeof total === "number" ? total : null;
}

export interface ImageEditRequest {
  apiKey: string;
  model: string;
  prompt: string;
  /** The first is the image being edited; any others are extra references. */
  images: ImageInput[];
  signal: AbortSignal;
}

// No input_fidelity here: it is a gpt-image-1 parameter, and gpt-image-2 rejects
// the request outright with invalid_input_fidelity_model rather than ignoring it.
// Input detail is preserved by the prompt instead - see ENHANCE_PROMPT, which
// spells out what must not change.

/**
 * One /v1/images/edits call, returning the rendered PNG bytes.
 *
 * multipart/form-data rather than JSON - the endpoint takes file parts. Node's
 * global FormData/Blob cover this, so no multipart dependency is needed.
 */
async function requestImageEdit(
  req: ImageEditRequest
): Promise<{ bytes: Buffer; usage: CallUsage }> {
  const startedAt = Date.now();

  // Timed outside withRetry, so a call that was rate-limited and backed off
  // reports the time it really took rather than the time of the attempt that
  // happened to succeed.
  const { bytes, tokens } = await withRetry(
    `images/edits ${req.model}`,
    req.signal,
    async () => {
      const form = new FormData();
      form.append("model", req.model);
      form.append("prompt", req.prompt);
      form.append("size", IMAGE_SIZE);
      form.append("quality", IMAGE_QUALITY);
      form.append("n", "1");

      for (const image of req.images) {
        // `image[]` (not `image`) is what the endpoint expects for the
        // multi-image form, and it accepts a single entry too - so one code path
        // covers both.
        form.append(
          "image[]",
          new Blob([new Uint8Array(image.bytes)], {
            type: mimeForFilename(image.filename),
          }),
          image.filename
        );
      }

      let res: Response;
      try {
        res = await fetch(OPENAI_IMAGE_EDITS_URL, {
          method: "POST",
          signal: req.signal,
          headers: { Authorization: `Bearer ${req.apiKey}` },
          body: form,
        });
      } catch (err: any) {
        if (err?.name === "AbortError") throw err;
        throw new OpenAiError(`Could not reach OpenAI: ${err.message}`);
      }

      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        const retryAfter = Number(res.headers.get("retry-after"));
        throw new OpenAiHttpError(
          `OpenAI returned ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
          res.status,
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null
        );
      }

      const body: any = await res.json();
      const b64 = body?.data?.[0]?.b64_json;
      if (typeof b64 !== "string" || b64.length === 0) {
        throw new OpenAiError("OpenAI did not return an image");
      }
      return { bytes: Buffer.from(b64, "base64"), tokens: readUsage(body) };
    }
  );

  return { bytes, usage: { durationMs: Date.now() - startedAt, tokens } };
}

let imageTransport = requestImageEdit;

/** Swaps the image transport. Test-only; always restore the previous value. */
export function setImageTransport(next: typeof requestImageEdit) {
  const previous = imageTransport;
  imageTransport = next;
  return previous;
}

function mimeForFilename(filename: string): string {
  return MIME_BY_EXT[path.extname(filename).toLowerCase()] || "image/jpeg";
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

/** Pulls the structured JSON payload out of a Responses API result. */
function readStructuredOutput<T>(body: any): T {
  const message = Array.isArray(body?.output)
    ? body.output.find((item: any) => item.type === "message")
    : null;

  // With tools enabled the message is preceded by tool-call items, and the text
  // is not always the first content entry, so search rather than index blindly.
  const content: any[] = Array.isArray(message?.content) ? message.content : [];

  const refusal = content.find((c) => c?.type === "refusal");
  if (refusal) {
    throw new OpenAiError(`Model refused the request: ${refusal.refusal}`);
  }

  const text = content.find(
    (c) => c?.type === "output_text" && typeof c.text === "string"
  )?.text;

  if (typeof text !== "string") {
    throw new OpenAiError("Unexpected response shape from OpenAI");
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new OpenAiError("OpenAI returned text that was not valid JSON");
  }
}

// ---------------------------------------------------------------------------
// Stage 1 - research
// ---------------------------------------------------------------------------

export interface ResearchResult {
  productNameEn: string;
  productNameHe: string;
  brand: string;
  modelCode: string;
  confidence: "high" | "medium" | "low";
  searchQueryUsed: string;
  sourceUrls: string[];
  /**
   * A short factual description of what the product physically looks like,
   * written by the model that actually examined the photos.
   *
   * This exists because gpt-image-2 is now called directly. Previously a
   * reasoning model sat in front of it and could describe the product in its own
   * words; now the prompt is all the image model gets, so the description has to
   * be carried explicitly or the generated images drift off the real item.
   */
  appearance: string;
  /**
   * Index into the supplier photos of the best one to seed generation from.
   *
   * Generation used to pick at random, which meant a blurred or badly-angled
   * upload could end up as the reference for the whole marketing set. The model
   * has just examined every photo for identification, so it is already in the
   * best position to say which one shows the product most clearly.
   */
  bestImageIndex: number;
  /**
   * The colour versions the model could actually SEE across the supplier photos,
   * in the order it saw them presented.
   *
   * Empty unless there are at least two of them - one colour is not a range, and
   * the colour grid this feeds would have nothing to compare. Normalising that
   * here means the generate stage only has to ask whether the list is non-empty.
   */
  colorVariants: ColorVariant[];
  /**
   * What this call cost. Research runs web search over every supplier photo, so
   * it is not a rounding error against the image calls - and it produces no
   * image row, so it would be invisible if the totals were summed from images.
   */
  usage: CallUsage;
}

const RESEARCH_PROMPT = [
  "You are identifying a product for an Israeli e-commerce store built on WooCommerce.",
  "The products are sourced from Chinese suppliers.",
  "",
  "The attached photographs are ALL the raw supplier images of ONE single product,",
  "shot from different angles and including any packaging or accessory shots.",
  "",
  "YOUR MAIN TASK, in priority order: identify the exact product in the photographs,",
  "find it for sale online, and give it a name in Hebrew. The other fields you return",
  "are secondary - get the identification and the name right first.",
  "",
  "STEP 1 - READ THE PHOTOGRAPHS",
  "Examine EVERY photograph, not just the first. Read every legible detail across the",
  "whole set: brand marks, model numbers, printed text on the item or its box - in any",
  "language, Chinese included - port layouts, button arrangements, connector types,",
  "materials, shape. A model number often appears on only one shot: the rating plate,",
  "the underside, or the packaging. The decisive detail may be in the last image.",
  "Combine what you learn from all of them into ONE identification.",
  "",
  "STEP 2 - SEARCH FOR IT",
  "You CANNOT search by image. Searching is text only, so turn what you saw into",
  "written queries. Do not stop after one search - make several attempts and refine",
  "the wording as you learn what works.",
  "",
  "Search these marketplaces FIRST, in this order: Alibaba, AliExpress, Amazon.",
  "These products come from Chinese suppliers, so that is where they are most likely",
  "listed. Manufacturer pages and other retailers are worth checking afterwards.",
  "",
  "Query strategy, most precise first:",
  "- The model code on its own, if you could read one. This is the sharpest query",
  "  available - try it before anything else.",
  "- Brand plus model code.",
  "- Brand plus product type.",
  "- With no brand or model code: a precise description of the object - what it is,",
  "  its category, its distinguishing features, its material and its form. Use Chinese",
  "  search terms too if you could read Chinese text on the item or its box.",
  "If a search comes back wrong or too broad, change the wording and search again.",
  "",
  "STEP 3 - VERIFY BEFORE YOU CLAIM A MATCH",
  "A listing with a similar name is NOT the same product. Before you treat anything as",
  "found, check that what the listing describes genuinely matches what you see in the",
  "photographs: the same form, the same features, the same ports and controls, the same",
  "materials. If it does not match, keep searching or report lower confidence. Never",
  "settle for something merely similar and present it as the product.",
  "",
  "WHAT TO RETURN",
  "- productNameEn: concise retail-ready English name, at most 70 characters.",
  "  Describe the product itself - never the photo, background or lighting.",
  "- productNameHe: the name as an Israeli shopper would actually search for it.",
  "  Translate the descriptive words into Hebrew, but leave brand names, model codes,",
  "  units and measurements in their original Latin form - Israeli product listings",
  "  are written that way, e.g. 'מברגה Bosch GSR 18V-50'. Never transliterate a brand",
  "  into Hebrew letters, and never translate a model code.",
  "- NEVER return an empty name, in either language. If you found the product, base",
  "  the name on what the real listings call it. If you did NOT find it, write the name",
  "  yourself from the photographs alone - what the object is, plus its most obvious",
  "  distinguishing features - and translate that into Hebrew. A descriptive name you",
  "  composed is a valid answer; an empty name is not. Say so through confidence, not",
  "  by leaving the field blank.",
  "- confidence: 'high' if you located this exact model online AND verified against the",
  "  photographs that it is the same item. 'medium' if you found the product family but",
  "  not the exact variant, or could not fully verify the match. 'low' if you could not",
  "  find it and named it from the photographs yourself. Report this honestly - it is",
  "  recorded against the product so a human can tell how much to trust the result.",
  "- searchQueryUsed: the queries you actually ran, best one first, separated by ' | '.",
  "- brand / modelCode: empty strings if genuinely not determinable.",
  "- appearance: 2-4 sentences in ENGLISH describing exactly what the product",
  "  physically looks like - its form, proportions, colours, materials, finish,",
  "  and where its notable parts (buttons, ports, handles, markings) sit. Write it",
  "  so that someone who has never seen the product could draw it correctly from",
  "  your words alone. Describe only the object, never the photo's background or",
  "  lighting. This text is fed to an image model, so be concrete and visual.",
  "- bestImageIndex: the 0-based index of the ONE supplied photograph that shows",
  "  the product most clearly and completely - sharp focus, the whole item in",
  "  frame, an informative angle, minimal clutter or packaging. This photo is used",
  "  as the visual reference for newly generated marketing images, so pick the one",
  "  that best represents what the product actually looks like. The first photo is",
  "  index 0.",
  "- colorVariants: the colour versions of this product that are VISIBLE in the",
  "  photographs. Supplier sets often show one item in several finishes - either as",
  "  separate shots, or as a single composite picture with every colour side by side.",
  "  List each distinct colour once, in the order the supplier presents them, with a",
  "  plain English colour name and the 0-based index of the photograph that shows it",
  "  most clearly. The same index may appear several times when one photograph shows",
  "  several colours. Return an empty array unless you can genuinely SEE the same",
  "  product in more than one colour: do not infer variants from a spec sheet, from",
  "  text on the packaging, or from what you know the model is generally sold in, and",
  "  never list the colours of packaging, accessories or the background.",
  "- sourceUrls: the pages you actually used.",
].join("\n");

const RESEARCH_SCHEMA = {
  type: "object",
  properties: {
    productNameEn: { type: "string", description: "Retail-ready English name, max 70 chars" },
    productNameHe: {
      type: "string",
      description:
        "Hebrew product name: descriptive words in Hebrew, brand names, model codes " +
        "and units left in Latin script",
    },
    brand: { type: "string" },
    modelCode: { type: "string" },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    searchQueryUsed: {
      type: "string",
      description: "Every query actually run, best first, separated by ' | '",
    },
    sourceUrls: { type: "array", items: { type: "string" } },
    appearance: {
      type: "string",
      description:
        "English visual description of the product itself, concrete enough to " +
        "draw from. Fed to the image model.",
    },
    bestImageIndex: {
      type: "integer",
      description:
        "0-based index of the clearest, most complete supplied photograph, to " +
        "use as the visual reference for generated images",
    },
    colorVariants: {
      type: "array",
      description:
        "Distinct colour versions of the product visible in the photographs, in " +
        "the order presented. Empty when only one colour is shown.",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Plain English colour name, e.g. 'mustard yellow'",
          },
          imageIndex: {
            type: "integer",
            description:
              "0-based index of the supplied photograph showing this colour most clearly",
          },
        },
        required: ["name", "imageIndex"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "productNameEn",
    "productNameHe",
    "brand",
    "modelCode",
    "confidence",
    "searchQueryUsed",
    "sourceUrls",
    "appearance",
    "bestImageIndex",
    "colorVariants",
  ],
  additionalProperties: false,
};

/**
 * How many colours one grid may show.
 *
 * Ten is three rows of four, three and three in a square image - past that the
 * cells get small enough that the image model stops rendering the product
 * recognisably in each one, which is the whole point of the picture. A product
 * sold in more finishes than this gets the first ten the supplier presents,
 * which are the ones the supplier led with.
 */
export const MAX_COLOR_VARIANTS = 10;

/**
 * Cleans up the colour list the model returned.
 *
 * Everything here is defensive against a plausible-looking but unusable answer:
 * a photo index that does not exist would index `undefined` in the generate
 * stage, the same colour named twice would produce two identical cells, and a
 * single colour is not a range worth drawing a grid of.
 */
function readColorVariants(raw: unknown, imageCount: number): ColorVariant[] {
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const variants: ColorVariant[] = [];

  for (const entry of raw) {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());

    const index = Number(entry?.imageIndex);
    variants.push({
      name,
      imageIndex:
        Number.isInteger(index) && index >= 0 && index < imageCount ? index : 0,
    });

    if (variants.length === MAX_COLOR_VARIANTS) break;
  }

  return variants.length >= 2 ? variants : [];
}

/**
 * Identifies the product and locates it online.
 *
 * Note what this is NOT: a reverse image search. The web_search tool takes text
 * queries only - it can return images, but it cannot be given one to look up. So
 * the model reads the photographs, writes a query from what it can see, and
 * searches with that. Identification therefore succeeds or fails on whether
 * something legible or distinctive made it into the photos: a readable model code
 * is found reliably, an unbranded generic item is searched on a description and
 * may only ever be matched approximately. The prompt tells the model to say so
 * through `confidence` rather than presenting a near-match as the real thing.
 *
 * Lifting that ceiling needs a real reverse-image lookup (Google Lens, Bing Visual
 * Search, SerpApi) run before this call, with its findings passed in as text.
 */
export async function researchProduct(opts: {
  apiKey: string;
  model: string;
  imageUrls: string[];
  signal: AbortSignal;
}): Promise<ResearchResult> {
  const startedAt = Date.now();

  const body = await transport(
    {
      model: opts.model,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: RESEARCH_PROMPT },
            ...opts.imageUrls.map((url) => ({
              type: "input_image",
              image_url: url,
              detail: "high", // model numbers and port shapes are small details
            })),
          ],
        },
      ],
      // Text results only. Image results used to be collected here and saved to
      // the product as "web search" pictures, but those were only ever whatever
      // matched the query rather than confirmed photos of this exact item, so the
      // gallery is now supplier photos and generated images alone. Searching for
      // text costs fewer tokens too.
      tools: [{ type: "web_search" }],
      text: {
        format: {
          type: "json_schema",
          name: "product_research",
          schema: RESEARCH_SCHEMA,
          strict: true,
        },
      },
    },
    { apiKey: opts.apiKey, signal: opts.signal }
  );

  const parsed = readStructuredOutput<ResearchResult>(body);

  if (!parsed.productNameEn?.trim()) {
    throw new OpenAiError("OpenAI response did not include a product name");
  }

  // Clamped rather than trusted: an out-of-range index would otherwise index
  // undefined and take down the generate stage. 0 is a safe fallback - it is the
  // first upload, which is what the old code effectively started from.
  const bestImageIndex =
    Number.isInteger(parsed.bestImageIndex) &&
    parsed.bestImageIndex >= 0 &&
    parsed.bestImageIndex < opts.imageUrls.length
      ? parsed.bestImageIndex
      : 0;

  return {
    ...parsed,
    productNameEn: parsed.productNameEn.trim(),
    productNameHe: (parsed.productNameHe || "").trim(),
    confidence: parsed.confidence || "low",
    sourceUrls: Array.isArray(parsed.sourceUrls) ? parsed.sourceUrls : [],
    appearance: (parsed.appearance || "").trim(),
    bestImageIndex,
    colorVariants: readColorVariants(parsed.colorVariants, opts.imageUrls.length),
    usage: { durationMs: Date.now() - startedAt, tokens: readUsage(body) },
  };
}

// ---------------------------------------------------------------------------
// Casting
// ---------------------------------------------------------------------------

/**
 * Who is allowed to appear in any picture this store publishes.
 *
 * The products come from Chinese suppliers, so every raw photo was shot for a
 * Chinese market and the people in it were cast for that market. The store sells
 * to Israeli shoppers, and a gallery of models who visibly are not the customer
 * reads as a drop-shipped listing rather than a local shop - so the cast is
 * localised in the same breath as the captions are translated into Hebrew.
 *
 * Stated in one place and shared by the enhancement, generation and manual-edit
 * prompts, because the images it governs sit side by side on one product page:
 * an enhanced supplier photo next to a generated lifestyle scene next to the
 * banner. Casting each of those separately is how a single listing ends up
 * showing three unrelated sets of people.
 *
 * "Diverse" here is not decoration - it is accuracy. Israel is a country of very
 * mixed appearance, so a single narrow look would be as wrong as the one being
 * replaced.
 */
const CAST_LOOK = [
  "they must look like this store's customers: Israeli, Mediterranean, Middle",
  "Eastern, European or otherwise international in appearance. Draw on the real",
  "variety of people in Israel - complexions from fair to olive to brown, hair from",
  "light to black and straight to curly, a range of ages and builds. Do NOT depict",
  "East Asian or Chinese models.",
].join("\n");

/**
 * Casting direction for a newly generated image.
 *
 * The reference-photograph clause is the load-bearing one. Generation is seeded
 * with a real supplier photo, and the surrounding prompt tells the model to
 * reproduce what it sees there faithfully - which, left unqualified, invites it
 * to reproduce the supplier's model along with the product.
 */
const PEOPLE_STYLE = [
  "PEOPLE IN THE IMAGE:",
  "",
  "Whenever anyone is visible - a whole figure, a face, or only a pair of hands -",
  CAST_LOOK,
  "",
  "- Take the PRODUCT from the reference photographs and nothing else. Never copy a",
  "  person, a face, a hand, a skin tone or a body from a reference photograph: those",
  "  photos were shot for Chinese suppliers and their casting does not carry over.",
  "- Everyday contemporary clothing suited to an Israeli home - no traditional,",
  "  regional or period costume, and no religious dress unless the product itself is",
  "  religious.",
  "- Anatomy must be correct: five fingers, a natural grip, no distorted, duplicated",
  "  or missing limbs. If a face cannot be rendered convincingly at this size, frame",
  "  it out - crop above the shoulders, turn the person away, or show hands only -",
  "  rather than render it badly.",
].join("\n");

/**
 * Which kinds can put a person in frame, and therefore need the casting above.
 *
 * Kept explicit rather than inferred from the briefs: 'feature' and 'color' state
 * that nobody appears at all, and handing them casting direction would read as
 * permission to add someone.
 */
const KIND_MAY_SHOW_PEOPLE: Record<ImageKind, boolean> = {
  main: false,
  lifestyle: true,
  product_use: true,
  feature: false,
  nasbanner: true,
  size: false,
  color: false,
  installation: false,
};

// ---------------------------------------------------------------------------
// Stage 4 - enhancement
// ---------------------------------------------------------------------------

const ENHANCE_PROMPT = [
  "Enhance this product photograph for an Israeli online store listing. Three jobs:",
  "improve the image quality, recast any person shown, and translate the captions a",
  "designer laid over the photograph into Hebrew. Text that is part of the product",
  "itself is never touched.",
  "",
  "Improve the image quality: increase sharpness and fine detail, reduce noise,",
  "grain and JPEG artefacts, correct exposure and white balance, make the colours",
  "accurate and the lighting even. Clean up dust specks, watermarks and price",
  "stickers.",
  "",
  "Keep the photograph itself as it is. Do not restyle it, do not relight it as a",
  "studio shot, do not replace or remove the background, and do not move, rotate or",
  "recompose the product. The framing and the setting stay the same. The only things",
  "you may change are who any person in it is, and the overlaid captions - both",
  "covered below.",
  "",
  "Do NOT change the product. Preserve exactly: its shape and proportions, every logo",
  "and brand mark, the number and position of every button, port, vent and connector,",
  "the colour, the material and the finish.",
  "",
  "RECAST ANY PERSON IN THE PHOTOGRAPH. This image is for an Israeli store.",
  "",
  "If any person is visible - a whole figure, a face, an arm, or just a hand holding",
  `the product - ${CAST_LOOK}`,
  "",
  "Change ONLY who they are. Everything else about them stays exactly as photographed:",
  "the same pose and gesture, the same position and scale in the frame, the same body",
  "proportions, the same direction of gaze, the same hands in the same grip on the",
  "product, the same clothing in the same colours and cut, the same lighting falling",
  "on them and the same shadows cast. Facial features, hair and skin tone change to",
  "suit the new person; nothing else in the picture moves. Hands stay anatomically",
  "correct - five fingers, a natural grip.",
  "",
  "If nobody is visible in the photograph, do not add anyone.",
  "",
  "TRANSLATE THE OVERLAY TEXT ONLY. This image is for an Israeli store.",
  "",
  "Before you touch ANY text, decide which of two kinds it is. Apply this test to",
  "every single piece of text in the picture, one at a time:",
  "",
  "  Would this text still be there if the photograph did not exist - if the real",
  "  object were sitting on a table in front of you?",
  "",
  "  YES -> it is PRODUCT TEXT. Leave it completely untouched.",
  "  NO, a designer added it on top of the picture -> it is OVERLAY TEXT. Translate it.",
  "",
  "PRODUCT TEXT - NEVER TRANSLATE, NEVER REWRITE, NEVER REDRAW. This is an absolute",
  "rule and it overrides every other instruction in this brief. It covers any wording",
  "that is physically on the object, whatever language it is in, including:",
  "- Sewn-on, woven, embroidered, screen-printed, heat-pressed or glued labels,",
  "  patches, badges, tags, tabs and emblems on fabric, leather, webbing or straps.",
  "- Text printed, moulded, engraved, etched, embossed, laser-marked, painted or",
  "  stickered onto the product body, its buttons and controls, its rating or",
  "  warning plate, its cabling, its packaging, its box or its manual.",
  "- Text on anything else really present in the scene: signage, a screen, a garment,",
  "  a prop, a wall.",
  "",
  "For product text, every letter, word, language, glyph, layout, curve, alignment,",
  "colour and stitch stays byte-for-byte as photographed. Do not translate it into",
  "Hebrew. Do not translate it out of Hebrew. Do not translate part of it and keep",
  "the rest. Do not reflow or re-letter it. Do not tidy, straighten or sharpen it",
  "beyond the general quality pass. If a label carries two languages, both stay.",
  "You may only make the existing letterforms clearer - never different.",
  "",
  "A sewn-on patch or a printed label is the single most common mistake here. It sits",
  "flat on the product and reads like a caption, so it looks translatable - it is not.",
  "It is part of the object the customer receives. If text sits on a patch, a label,",
  "a tag or any surface of the product, it is PRODUCT TEXT even when it is pure",
  "marketing wording, even when it is a slogan, and even when it is in English.",
  "",
  "Someone buying this receives the real object with that original wording on it, so",
  "changing it would misrepresent the item.",
  "",
  "OVERLAY TEXT is only what a designer composited on top of the finished photograph:",
  "marketing captions, feature callouts with leader lines or arrows, annotation",
  "labels, promotional banners and price flashes. It floats above the scene, it is",
  "unaffected by the scene's lighting, perspective, folds, creases or shadows, and it",
  "would vanish if you had the real object in your hands. Translate that into HEBREW.",
  "",
  "If you are not certain which kind a piece of text is, treat it as PRODUCT TEXT and",
  "leave it alone. Leaving a caption in English is a small miss; rewriting the",
  "product is a defect.",
  "",
  "Within the overlay text you do translate:",
  "- Keep each piece in the same place, at the same size, in the same style and colour",
  "  as the original. You are translating it, not redesigning the image.",
  "- Hebrew reads right to left; lay each translated line out accordingly.",
  "- DO translate units into Hebrew, keeping the numeral: 150ml -> 150 מ\"ל,",
  '  28cm -> 28 ס"מ, 18V -> 18 וולט, 2.5kg -> 2.5 ק"ג, 1L -> 1 ליטר.',
  "- Do NOT translate or transliterate brand names, logos, model codes or",
  "  certification marks (CE, UL, RoHS) - those stay exactly as they are.",
  "- Do not add text anywhere the original had none, and do not remove text that",
  "  carries meaning. If a piece of overlay text is too small or blurred to read",
  "  reliably, leave it exactly as it is rather than guessing at it.",
  "- Overlay text already written in Hebrew is already done: leave it as it is.",
  "",
  "If the photograph has no overlay text at all - and most supplier photographs of a",
  "bare product have none - change no text whatsoever. Every word in the picture then",
  "belongs to the product, and the job is the quality pass and the recast alone.",
  "",
  "The result must look like the same photograph, taken with a better camera, shot",
  "with a local model, with any added-on captions now in Hebrew - and with every word",
  "that lives on the product itself completely unchanged.",
].join("\n");

/**
 * Improves a supplier photo, recasts anyone in it for the Israeli market, and
 * puts its overlaid captions into Hebrew, via gpt-image-2.
 *
 * The recast is why this stage is not simply "keep the photograph as it is". A
 * supplier photo that shows a person shows a person cast in China, and that photo
 * goes onto the listing unchanged otherwise - so this is the only point at which
 * it can be localised. It is scoped as tightly as the caption translation is:
 * identity changes, the composition does not. See CAST_LOOK.
 *
 * The translation is the reason this has to be a generative call rather than a
 * sharp filter: rewriting wording baked into the pixels means repainting those
 * regions. It is also the riskiest part - text is where image models are weakest -
 * so the prompt pins position, size and style, and tells the model to leave
 * anything it cannot read reliably alone rather than inventing a guess.
 *
 * The overlay/physical split matters commercially: captions a designer added are
 * marketing copy and should speak Hebrew, but wording moulded or printed onto the
 * product is a description of the object the customer actually receives, and
 * translating that would misrepresent it.
 *
 * That split gets a disproportionate amount of the prompt because the model kept
 * getting it wrong in one specific way: a sewn-on label or printed patch sits flat
 * against the product and reads like a caption, so it was being translated along
 * with the real captions - rewriting the goods rather than the marketing. Hence the
 * explicit "would this text exist if you held the real object" test, the list of
 * label-shaped surfaces, and the instruction to fall back to leaving text alone
 * whenever the classification is unclear.
 */
export async function enhanceImage(opts: {
  apiKey: string;
  imageModel: string;
  image: ImageInput;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string; usage: CallUsage }> {
  const { bytes, usage } = await imageTransport({
    apiKey: opts.apiKey,
    model: opts.imageModel,
    prompt: ENHANCE_PROMPT,
    images: [opts.image],
    signal: opts.signal,
  });

  return { bytes, prompt: ENHANCE_PROMPT, usage };
}

// ---------------------------------------------------------------------------
// Manual per-image "Improve Image"
//
// Triggered by the button on an image card, not by the enrichment run. The
// user types an arbitrary instruction ("make the background pure white",
// "remove the price sticker") and that decides what the edit does - there is no
// house brief for it, unlike enhanceImage or generateMarketingImage above.
//
// The one house rule that does still apply is casting. Every other path localises
// who appears in the picture, and a hand-edited image publishes to the same
// listing as the rest - so without this, "make the background white" would quietly
// hand back a supplier's model on a white background.
// ---------------------------------------------------------------------------

/**
 * Edits one existing image using a user-supplied instruction, via gpt-image-2.
 * Same "edit" mechanics as enhanceImage, but the prompt comes from the person
 * looking at the image rather than being fixed by the pipeline.
 */
/**
 * The casting rule appended to a hand-typed instruction.
 *
 * Deliberately conditional and short. The user's instruction is the brief and
 * this must not compete with it: it only says who a person is if the edit leaves
 * one visible, and explicitly declines to put anyone in a picture that has none.
 */
const MANUAL_CAST_RULE = [
  "",
  "",
  "Also, whatever the instruction above asks for: if a person is visible in the",
  `result - a figure, a face, or just a hand - ${CAST_LOOK}`,
  "Keep their pose, position, clothing and the composition as they are; only who",
  "they are changes. If no person is visible, do not add one.",
].join("\n");

export async function improveImageWithPrompt(opts: {
  apiKey: string;
  imageModel: string;
  image: ImageInput;
  prompt: string;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string; usage: CallUsage }> {
  // The instruction stays the brief; the casting rule rides along behind it. The
  // caller stores what the user typed separately, so this does not rewrite it.
  const prompt = opts.prompt + MANUAL_CAST_RULE;

  const { bytes, usage } = await imageTransport({
    apiKey: opts.apiKey,
    model: opts.imageModel,
    prompt,
    images: [opts.image],
    signal: opts.signal,
  });

  return { bytes, prompt, usage };
}

// ---------------------------------------------------------------------------
// Stage 5 - generation
// ---------------------------------------------------------------------------

/**
 * What each generated image shows.
 *
 * A fixed set, not a per-product choice. The old code had the research model pick
 * between size charts, colour grids and installation sequences for each product,
 * which meant a lot of machinery deciding which specialised layout a product
 * deserved - and those layouts are the ones image models render worst, being
 * dense with small text. The listing wants product-in-use shots, lifestyle scenes
 * and promotional banners; that is what GENERATED_KINDS are.
 *
 * Two of them are banners and they are not interchangeable. 'feature' is the spec
 * banner - product centred on a flat background, callouts pointing at the parts
 * that matter, aimed at someone already comparing models. 'nasbanner' is the
 * opposite pitch: a real photograph of the outcome, aimed at someone who has the
 * problem but has not yet gone looking for a product. A listing wants both.
 *
 * 'color' is the one specialised layout that came back, on a different footing:
 * it is not chosen from a menu but produced only when research saw the product
 * in more than one colour, its content is dictated by what was seen rather than
 * invented, and its only text is cell numbers - so it avoids what made the old
 * specialised kinds unreliable. Its brief here is a summary; the prompt it
 * actually sends is buildColorGridPrompt.
 *
 * size/installation keep briefs only so the Record stays total.
 */
const KIND_BRIEFS: Record<ImageKind, string> = {
  main: "A clean hero shot of the product on a plain background.",
  lifestyle:
    "The product sitting naturally in a realistic Israeli home or workplace, in warm " +
    "natural light, as part of the room rather than the subject of a catalogue shot. " +
    "A local person may be partially in frame. No text of any kind.",
  product_use:
    "A clear demonstration of the product performing its main task, close enough that " +
    "what it does is immediately obvious. A local person's hands may be in frame " +
    "using it. No text.",
  feature:
    "A promotional banner: the product shown large and clearly, a bold Hebrew headline " +
    "across the top naming its single most compelling selling point, and one or two " +
    "small outlined callout labels placed beside the exact parts they describe.",
  nasbanner:
    "A photographic lifestyle banner carrying a problem-to-solution message: a real " +
    "scene of someone enjoying the result this product gives them, with a Hebrew " +
    "headline naming that result, a short supporting line, and a call-to-action button.",
  size: "The product beside a familiar everyday object for scale.",
  color:
    "A numbered grid of identical shots of the product, one cell per colour it is " +
    "sold in.",
  installation: "A short numbered sequence showing how the product is set up.",
};

/**
 * The house style for banner images.
 *
 * Locked down deliberately: these images sit together on one product page, and a
 * set that drifts in typeface and colour from image to image reads as a collage
 * of stock art rather than one product's gallery. Every constraint here exists to
 * make four separately generated pictures look like one designer made them.
 */
const BANNER_STYLE = [
  "LAYOUT AND STYLE - follow these exactly, they are a house style:",
  "- Composition: a bold Hebrew headline across the TOP of the image, the product",
  "  large and centred below it, generous empty space around everything. Optionally",
  "  one short subtitle line directly under the headline.",
  "- Background: a single flat, very light neutral colour (white or a barely-tinted",
  "  off-white). No gradients, no patterns, no scenery, no props that were not asked",
  "  for, no drop shadows behind the text.",
  "- Typography: ONE typeface for every word in the image - a clean, heavy, modern",
  "  geometric Hebrew sans-serif. The headline is bold and much larger than anything",
  "  else. Do not mix typefaces, do not use script, serif, handwritten or decorative",
  "  lettering, and do not outline, emboss or add shadow to the letters.",
  "- COLOUR PALETTE - the image may use ONLY these three colours for all text and",
  "  graphic elements, plus the product's own real colours:",
  "    black (#111111), white (#FFFFFF), burgundy red (#8A1538).",
  "  Headline in black. A subtitle, if present, in burgundy red. Callout labels are",
  "  black text in a white box with a thin black outline. No other colour appears in",
  "  any text, box, line, arrow, number or underline - no blue, no green, no orange,",
  "  no gold, no pastel.",
  "- Callouts: thin rectangular outline, square corners, sitting near the part they",
  "  refer to, connected by a short straight thin line if needed. Never covering the",
  "  product.",
  "- No people, no faces and no hands anywhere in the image - not in the scene and",
  "  not carried over from the reference photograph. This banner is the product",
  "  alone on its background.",
  "- No logos, badges, price tags, star ratings, seals, sale stickers, borders or",
  "  watermarks of any kind.",
].join("\n");

/**
 * The house style for the NAS banner - the problem-to-solution one.
 *
 * The opposite construction to BANNER_STYLE, deliberately. That one is a product
 * shot with copy added: flat background, item centred, the picture serving the
 * text. This one is a photograph first - a real scene, filling the frame, with the
 * copy laid into an empty part of it. The product is often small in frame or barely
 * visible, because the subject is the outcome the customer gets rather than the
 * object they buy.
 *
 * The message is what makes it work. The headline names the AFTER state and lets
 * the problem be understood by implication - "smooth feet at home" tells you both
 * what you get and what you currently put up with, without ever saying anything
 * unpleasant. Naming the problem outright reads as an accusation on a product page,
 * so the prompt is explicit that only the resolved state is shown and stated.
 */
const NAS_BANNER_STYLE = [
  "LAYOUT AND STYLE - follow these exactly, they are a house style:",
  "",
  "THE PHOTOGRAPH:",
  "- This is a PHOTOGRAPH first, not a graphic. A real, natural, warmly lit scene in",
  "  a realistic home fills the ENTIRE frame, edge to edge. No flat colour panel, no",
  "  studio backdrop, no cut-out product floating on a background.",
  "- Show a local person comfortably enjoying the RESULT this product gives them - relaxed,",
  "  at ease, mid-moment, eyes often closed or gaze soft. The product is present, in",
  "  use or resting naturally to hand, but it does not have to dominate: the feeling",
  "  is the subject.",
  "- Composition: the person sits in the RIGHT half of the frame. The LEFT half is the",
  "  calmer, emptier part of the room, and all text goes there. Never place text over",
  "  the person's face or over the product.",
  "- Legibility: lay a soft dark gradient over the upper LEFT of the photograph,",
  "  deepest in the top-left corner and fading away to nothing by the middle of the",
  "  image and again towards the bottom. It must read as shadow falling across a",
  "  photograph - never as a solid box, panel, rectangle or hard edge.",
  "",
  "THE TEXT BLOCK - all of it in the left half, over the darkened area:",
  "- The headline and the supporting line share ONE common right-hand edge, at about",
  "  three-fifths of the way across the image from the left. Hebrew reads right to",
  "  left, so both are flush to that right edge and run leftwards.",
  "- 1. HEADLINE: 3-6 Hebrew words broken across exactly TWO lines, starting near the",
  "     top of the image. Very large and heavy - by far the biggest thing in the",
  "     picture, each line roughly a twelfth of the image height. Tight line spacing,",
  "     the two lines sitting close together. Warm off-white cream, close to #F2EDE7.",
  "- 2. SUPPORTING LINE: one short Hebrew line directly beneath the headline, ending",
  "     in a full stop. Regular weight, much smaller than the headline - roughly a",
  "     third of its size - in the same cream, flush to the same right edge.",
  "- 3. CALL-TO-ACTION BUTTON, below the supporting line and set well to the LEFT of",
  "     it, near the left edge of the image rather than under the text's right edge:",
  "     a rectangular OUTLINE only - a thin cream border, corners square or barely",
  "     rounded, completely transparent inside so the photograph shows through. Never",
  "     filled with colour. Inside it, centred, the Hebrew words 'קנה עכשיו' in the",
  "     same cream at the supporting line's size and weight, with generous space",
  "     between the words and the border.",
  "- 4. ARROW: ONE thin, hand-drawn, gently curving arrow in the same cream. It starts",
  "     just below the LEFT end of the supporting line, curves down and to the left,",
  "     and its single arrowhead points at the right-hand side of the button. Thin",
  "     line, no thicker than the button's border. One arrow only - no other arrows,",
  "     lines, flourishes or decoration anywhere in the image.",
  "",
  "TYPOGRAPHY AND COLOUR:",
  "- ONE clean, modern, geometric Hebrew sans-serif for every word in the image. The",
  "  headline is heavy; the supporting line and the button label are regular weight.",
  "  No script, serif, handwritten or decorative lettering, no outlines, no embossing,",
  "  no drop shadows on the letters.",
  "- Every piece of text, the arrow and the button border are the SAME warm off-white",
  "  cream. Nothing else is coloured - no burgundy, no blue, no gold, no accent tint,",
  "  no second text colour anywhere.",
  "- The rest of the palette is the scene's own soft, warm, natural neutrals, plus the",
  "  product's real colours. Keep the whole image calm and low in contrast apart from",
  "  the cream text against the darkened corner.",
  "- No logos, badges, price tags, discount flashes, star ratings, seals, borders or",
  "  watermarks of any kind.",
].join("\n");

/**
 * What the copy on a NAS banner has to say.
 *
 * Separate from the layout above because it governs the writing rather than the
 * picture, and it is the half that decides whether the banner sells anything.
 */
const NAS_BANNER_MESSAGE = [
  "THE MESSAGE - this banner has to tell a problem-to-solution story:",
  "- Work out what everyday frustration this product removes, then show and name only",
  "  the resolved state - the after, never the before.",
  "- The headline is the RESULT the customer gets, in their own words, not a product",
  "  specification and not a feature list. Something a person would actually want,",
  "  phrased so the problem it ends is understood without being spelled out.",
  "- The supporting line says how the product delivers that result - the reassuring",
  "  detail that makes the promise believable. One short line, no more.",
  "- Never show or describe the problem itself: no discomfort, no mess, no damage, no",
  "  before-and-after split, no unhappy person, no red crosses, warning signs or",
  "  prohibition symbols anywhere in the image.",
].join("\n");

/**
 * The extra brief a two-for-one product carries on its banner.
 *
 * Added to the message above rather than replacing it: the banner is still the
 * problem-to-solution one, with the offer in its headline and the terms of it in
 * a corner. Two units in the frame because a banner promising two of something
 * while showing one is the kind of mismatch a shopper notices.
 *
 * The digits go into the wording rather than onto the picture: the Hebrew reads
 * as one phrase - "זוג 1+1 מתלים יוקרתיים" - usually early in the line rather
 * than at the end, and a badge saying the same thing beside it is a second voice
 * competing with the headline.
 *
 * One box, one line, and the line is given here word for word rather than
 * described. Every deal the store runs says this same sentence, and a model
 * asked to phrase an offer itself writes a different one each time - which is
 * how a gallery ends up with three banners making three different promises.
 *
 * Only the words in brackets from src/lib/deal.ts stay out of the picture. They
 * are a note to a shopper reading a catalog listing, not something to letter
 * across a photograph - the box says the same thing in the wording a banner
 * wants. The digits are not stripped: they belong in the headline.
 */
const NAS_BANNER_DEAL = [
  "THE OFFER - this product is sold two-for-one, so the banner sells the pair",
  "and not a single unit:",
  "- Show TWO identical units of the product together in the frame - the same item",
  "  twice, not two different models, and not one unit with its own reflection.",
  '- Write "1+1" INSIDE the headline itself, as part of the same Hebrew phrase',
  "  and in the same typeface and size as the words around it. Put it wherever",
  '  the Hebrew reads naturally - "זוג 1+1 מתלים יוקרתיים" is how the store',
  "  writes it, so it usually sits early in the line rather than at the end. It",
  "  reads as part of what the product is, not as an announcement about it.",
  '- Write the digits exactly as 1+1. Never spell them out in Hebrew letters,',
  '  never as "2", and never as a price or a percentage.',
  "- Put ONE box in a corner of the image - a solid, clearly bounded panel that",
  "  sits on top of the photograph, in the palette already given.",
  "- Make that box LARGE: it spans between a third and a half of the width of",
  "  the image, and it is tall enough that its text nearly fills it, with only",
  "  a comfortable margin inside. It is a headline-weight element of the design,",
  "  not a caption, a footnote, a watermark or a small print disclaimer.",
  "- Its text is the second-largest text on the image: clearly smaller than the",
  "  headline, clearly LARGER than the supporting line and than any button or",
  "  call to action, set bold, in high contrast against the panel behind it, and",
  "  still comfortably readable when the whole image is shrunk to a thumbnail.",
  "- Place it in whichever corner leaves the product and the headline unobscured.",
  "- Inside that box write exactly this Hebrew line, word for word, and nothing",
  '  else: "דיל זוגי – המחיר כולל 2 יחידות"',
  "- Copy it character for character, including the digit 2 and the dash. Do not",
  "  translate it, do not reword it, do not shorten it, and do not add a second",
  "  line, a price, a percentage or a call to action inside the box.",
  "- Those are the only two places the offer appears: the digits inside the",
  "  headline, and that one box. No badge, flash, sticker, roundel, ribbon or",
  "  sash anywhere else, and no further line explaining the deal.",
].join("\n");

/**
 * Angles to rotate through when a kind is generated more than once in a set.
 *
 * Without these, asking for three banners sends the same prompt three times and
 * gets three near-copies - the brief, the style and the product are all
 * identical, so only sampling noise separates them. Each entry steers one
 * repeat somewhere genuinely different: another room, another task, another
 * selling point. Indexed modulo length, so a set larger than the list wraps
 * rather than falling back to sameness.
 *
 * The unused kinds keep a single entry so the Record stays total.
 */
const KIND_VARIATIONS: Record<ImageKind, string[]> = {
  main: [""],
  lifestyle: [
    "Set the scene in a living room or lounge.",
    "Set the scene in a kitchen or dining area.",
    "Set the scene in a bedroom, bathroom or home office - whichever suits this product.",
    "Set the scene outdoors, on a balcony, or in a garage or utility space.",
  ],
  product_use: [
    "Show the product mid-task, framed close, from a natural over-the-shoulder angle.",
    "Show a DIFFERENT task or a different part of the product being used, from a " +
      "clearly different angle to the other images in this set.",
    "Show the product being used from a low or side angle that reveals a part of " +
      "it the other images do not.",
  ],
  // One entry only: exactly one of these is made per product, so there is never a
  // repeat to steer somewhere different.
  nasbanner: [
    "Lead on the single result the customer most wants from this product, in the " +
      "room where they would most naturally enjoy it.",
  ],
  feature: [
    "Lead on the product's single strongest selling point.",
    "Lead on a DIFFERENT selling point to the obvious one, with a different " +
      "headline and different callout labels, and place the product differently " +
      "in the frame.",
    "Lead on a third, more specific selling point - a material, a capacity, a " +
      "convenience detail - again with its own headline and its own composition.",
  ],
  size: [""],
  color: [""],
  installation: [""],
};

/**
 * A short Hebrew word describing what each generated image actually shows, used
 * as the tail of its filename.
 *
 * Deliberately kept beside KIND_VARIATIONS and indexed identically: entry N here
 * describes variation N there, so a lifestyle shot the prompt set in a kitchen is
 * the one that ends up named "במטבח". Adding a variation without adding its word
 * here would silently start naming images after the wrong scene.
 *
 * Hebrew rather than the internal English label, because these filenames are what
 * WooCommerce serves to shoppers and to search engines, on a store whose customers
 * read Hebrew - `שואב חלונות במטבח.jpg` says something to them and to Google that
 * `...-product_use.jpg` does not.
 */
const KIND_VARIATION_WORDS: Record<ImageKind, string[]> = {
  main: ["ראשי"],
  lifestyle: ["בסלון", "במטבח", "בחדר", "בחוץ"],
  product_use: ["בשימוש", "בפעולה", "מבט קרוב"],
  feature: ["יתרונות", "תכונות", "מפרט"],
  nasbanner: ["הפתרון"],
  size: ["מידות"],
  color: ["מגוון צבעים"],
  installation: ["התקנה"],
};

/**
 * The Hebrew descriptor for one generated image, wrapping at the end of the list
 * exactly as the variation it names does.
 */
export function seoSuffixForKind(kind: ImageKind, variant = 0): string {
  const words = KIND_VARIATION_WORDS[kind];
  return words[variant % words.length];
}

/** Everything research learned that helps the image model draw the right object. */
export interface ProductContext {
  productNameEn: string;
  productNameHe: string;
  brand: string;
  modelCode: string;
  /** The visual description research wrote. May be empty on older runs. */
  appearance: string;
  /** Sold two-for-one. Only the NAS banner draws it: selling the offer is what
   *  that banner is for, and putting it on every image of the set would leave a
   *  gallery of near-identical adverts. */
  isOnePlusOne?: boolean;
}

/**
 * How the cells of a colour grid are laid out: one number per row, left to right.
 *
 * Four cells to a row at most, because the image is square: a fifth column makes
 * every cell a tall thin sliver, and the product in it too small to tell one
 * finish from another. So the rows grow instead - up to three of them at the ten
 * colour ceiling.
 *
 * Rows are balanced rather than filled: five colours read better as 3 + 2 than
 * as 4 + 1, which would leave a visibly empty cell the model then tends to fill
 * with something nobody asked for. Four gets its own floor of two rows for the
 * same reason - 2 + 2 is square, one row of four is a strip.
 */
export function colorGridRows(count: number): number[] {
  const rows = count <= 3 ? 1 : Math.max(2, Math.ceil(count / 4));
  const perRow = Math.floor(count / rows);
  const remainder = count % rows;
  return Array.from({ length: rows }, (_, i) => perRow + (i < remainder ? 1 : 0));
}

/**
 * Builds the prompt for the colour-variant grid. Exported for testing.
 *
 * Separate from buildGenerationPrompt because almost nothing the other kinds say
 * applies here: there is no Hebrew copy to rule on, no headline, no house banner
 * style, and the composition is dictated rather than described. What this prompt
 * spends its words on instead is sameness - one product, one angle, one scale,
 * one background, differing in colour only - because a grid whose cells drift in
 * framing reads as eight different products rather than one in eight finishes.
 *
 * The colours are numbered in the order research saw them, so the digits on the
 * image line up with ProductResearch.colorVariants and a person can tell later
 * what "colour 3" was.
 */
export function buildColorGridPrompt(
  product: ProductContext,
  colors: ColorVariant[]
): string {
  const rows = colorGridRows(colors.length);

  const identity = [
    product.brand && `Brand: ${product.brand}`,
    product.modelCode && `Model: ${product.modelCode}`,
  ]
    .filter(Boolean)
    .join(". ");

  return [
    `Create a colour-variant grid image for an Israeli online store selling: ${product.productNameEn}.`,
    ...(identity ? [identity + "."] : []),
    "",
    `LAYOUT: divide the square image into exactly ${colors.length} equal rectangular cells, ` +
      `arranged as ${rows.map((n, i) => `row ${i + 1}: ${n} cells`).join(", ")}. ` +
      "Cells are all the same size, butted together or separated by thin white gutters, " +
      "and reach the edges of the image - no outer frame, margin or border.",
    "",
    "Each cell shows THE SAME product in a different colour. Everything except the",
    "colour is identical from cell to cell: the same model, the same viewing angle,",
    "the same distance and scale, the same soft even studio lighting, and the same",
    "plain very light neutral background. The product is centred in its cell with",
    "comfortable space around it, and appears at the same size in every cell.",
    "",
    "THE CELLS, numbered left to right and then top to bottom:",
    ...colors.map((color, i) => `${i + 1}. ${color.name}`),
    "",
    "NUMBERING: print each cell's number inside that cell as a single large plain",
    "digit, dark grey-black (#111111), in a clean modern sans-serif, placed in the",
    "same spot in every cell - beside the product, clear of it, near the lower",
    "outer corner. No circle, box, outline or shadow around the digit.",
    "",
    "THE PRODUCT - this is the actual item, reproduce it faithfully:",
    product.appearance ||
      `${product.productNameEn}, as shown in the reference photographs.`,
    "",
    "The product must look exactly like the one in the reference photographs - same",
    "shape, proportions, materials, logos and details in every cell. The reference",
    "photographs also show the real colour finishes: match each listed colour to the",
    "real finish rather than to a generic version of that colour name. Do not",
    "redesign the product, do not invent features it does not have, and do not add",
    "branding it does not carry.",
    "",
    "NO TEXT other than the cell digits: no colour names, no product name, no",
    "headline, no captions, no labels, no logos, no watermarks, no price, in any",
    "language. No people, no hands, no plants, books, cups or any other prop, no",
    "scenery, no arrows and no decoration. Nothing in a cell except the product,",
    "its soft contact shadow and its number.",
  ].join("\n");
}

/**
 * Builds the prompt for one generated marketing image. Exported for testing.
 *
 * Carries the research findings explicitly - name, brand, model code and the
 * written appearance. When image calls went through a reasoning model, that model
 * had the research in its context and could describe the product itself; calling
 * gpt-image-2 directly means this prompt is the entire brief, so anything the
 * image needs to be correct has to be stated here.
 */
export function buildGenerationPrompt(
  kind: ImageKind,
  product: ProductContext,
  /** Which repeat of this kind within the set. 0 is the first. */
  variant = 0,
  /** Colour grid only: the variants to draw, in cell order. */
  colors: ColorVariant[] = []
): string {
  if (kind === "color" && colors.length > 0) {
    return buildColorGridPrompt(product, colors);
  }

  const variations = KIND_VARIATIONS[kind];
  const variation = variations[variant % variations.length];

  const identity = [
    product.brand && `Brand: ${product.brand}`,
    product.modelCode && `Model: ${product.modelCode}`,
  ]
    .filter(Boolean)
    .join(". ");

  const lines = [
    `Create a marketing image for an Israeli online store selling: ${product.productNameEn}.`,
    ...(identity ? [identity + "."] : []),
    "",
    `Image type: ${KIND_BRIEFS[kind]}`,
    ...(variation ? [variation] : []),
    "",
    "THE PRODUCT - this is the actual item, reproduce it faithfully:",
    product.appearance || `${product.productNameEn}, as shown in the reference photograph.`,
    "",
    "The product must look exactly like the one in the reference photograph - same",
    "shape, colour, proportions, logos and details. Do not redesign it, do not",
    "invent features it does not have, and do not add branding it does not carry.",
    "Copy the PRODUCT from the reference and nothing else: not its background, not",
    "its styling, and not any person or hand appearing in it.",
    "",
    "TEXT RULES - these are strict:",
    "- Every word you write must be in HEBREW. No English words, phrases or",
    "  sentences anywhere in the image.",
    "- The only exception is brand names, model codes and units (18V, 500ml, USB-C),",
    "  which stay in their original Latin form exactly as they appear on the product.",
    "  Do not transliterate them into Hebrew letters.",
    "- Keep the headline to about 3-6 words, and any other line of text to 2-5 words.",
    "- Hebrew reads right to left - lay text out accordingly, and right-align it.",
    `- If a product name is shown, use exactly: ${product.productNameHe}`,
    "- Prefer fewer words. Leaving a label out is better than writing one with",
    "  wrong or garbled text.",
  ];

  if (kind === "nasbanner") {
    // Its own treatment: a photograph carrying copy, rather than BANNER_STYLE's
    // product-on-a-flat-background layout. The message comes first because it is
    // what the picture has to be built around.
    lines.push("", NAS_BANNER_MESSAGE, "", NAS_BANNER_STYLE);
    if (product.isOnePlusOne) lines.push("", NAS_BANNER_DEAL);
  } else if (KIND_HAS_TEXT[kind]) {
    lines.push("", BANNER_STYLE);
  } else {
    // Scene images carry no copy, so they take the photographic treatment rather
    // than the banner layout - but the palette still applies to anything graphic.
    lines.push(
      "",
      "Photographic and natural, high quality, clean composition. No headline, no",
      "captions, no labels, no graphic overlay of any kind - this image is purely the",
      "product in its setting."
    );
  }

  // Last, so it is the most recent thing the model read before drawing, and after
  // the reference-photograph instructions it has to override.
  if (KIND_MAY_SHOW_PEOPLE[kind]) {
    lines.push("", PEOPLE_STYLE);
  }

  return lines.join("\n");
}

/** Generates one new marketing image, seeded with real photos of the product. */
export async function generateMarketingImage(opts: {
  apiKey: string;
  imageModel: string;
  kind: ImageKind;
  /** Which repeat of this kind within the set, so repeats differ from each other. */
  variant?: number;
  product: ProductContext;
  /**
   * Real photos of the product to draw from. Usually just the one research
   * picked as the clearest view; a colour grid passes the photo of each colour
   * as well, because a colour name in a prompt is a far weaker description of a
   * finish than the photograph of it.
   */
  references: ImageInput[];
  /** Colour grid only: the variants to draw, in cell order. */
  colors?: ColorVariant[];
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string; usage: CallUsage }> {
  const prompt = buildGenerationPrompt(
    opts.kind,
    opts.product,
    opts.variant ?? 0,
    opts.colors ?? []
  );

  const { bytes, usage } = await imageTransport({
    apiKey: opts.apiKey,
    model: opts.imageModel,
    prompt,
    images: opts.references,
    signal: opts.signal,
  });

  return { bytes, prompt, usage };
}
