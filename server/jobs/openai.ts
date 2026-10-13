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
// Units
// ---------------------------------------------------------------------------

/**
 * Which units get written in Hebrew and which keep their Latin symbol.
 *
 * Shared by research, generation and enhancement because they were contradicting
 * each other. Enhancement translated units into Hebrew while generation was told
 * units "stay in their original Latin form" - so a banner came out reading
 * "125x85 cm" on a store whose every other image said ס"מ.
 *
 * The split is what Israeli listings actually do, not a compromise between the
 * two old rules. A shopper reads sizes, weights and volumes in Hebrew: ס"מ, ק"ג,
 * ליטר. Electrical and technical ratings they read as symbols, the way they are
 * printed on the product itself and quoted in every spec table: 1200W, 18V,
 * 2000mAh. Writing those out in Hebrew letters looks wrong on a spec line, and
 * writing a size in Latin looks like an untranslated listing.
 */
const UNIT_RULE = [
  "UNITS - sizes, weights and volumes are written in HEBREW:",
  '  cm -> ס"מ    mm -> מ"מ    m -> מ\'    inches -> אינץ\'',
  '  ml -> מ"ל    L -> ליטר    g -> גרם    kg -> ק"ג',
  "  Keep the numeral exactly as it is and put the Hebrew unit after it:",
  '  125x85 cm becomes 125x85 ס"מ, 5 L becomes 5 ליטר, 2.5 kg becomes 2.5 ק"ג.',
  "Electrical and technical ratings keep their Latin symbol, because that is how",
  "they are printed on the product and quoted in every Israeli spec table:",
  "  W, V, A, Hz, mAh, RPM, dB - so 1200W, 18V and 2000mAh stay exactly as they are.",
  "Brand names, model codes and connector names (USB-C, HDMI) also stay Latin, and",
  "are never transliterated into Hebrew letters.",
].join("\n");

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
   * What the product DOES for its owner, in one English sentence.
   *
   * Separate from `appearance` because they answer different questions and the
   * banner needs this one: appearance says what the object looks like, which is
   * enough to draw it sitting on a table and says nothing about what putting it to
   * work looks like. A banner whose job is to show the product being used cannot
   * be built out of a description of its shape.
   */
  primaryFunction: string;
  /**
   * Where, by whom and how the product is really used.
   *
   * The banner used to invent its own setting, and it invented the same one every
   * time - a warm living room - because that is what "a realistic home" reads as.
   * So a folding beach mat got photographed on a lounge floor, and a child's
   * motorcycle harness got photographed on nobody. The scene is built from this
   * field now, so it has to name the real place and the real user.
   */
  usageContext: string;
  /**
   * The product's strongest concrete selling points, verified rather than guessed.
   *
   * English, for the image model's own understanding of the product.
   */
  keyFeatures: string[];
  /**
   * The same selling points in Hebrew, banner-ready.
   *
   * Written here rather than translated by the image model, for the same reason
   * the deal box is given word for word: gpt-image-2 letters supplied strings well
   * and composes Hebrew copy badly, so anything it has to say is safer arriving
   * already written.
   */
  keyFeaturesHe: string[];
  /**
   * The Hebrew banner headline, written by the model that identified the product.
   *
   * The headline was the weakest thing on the banner while the image model wrote
   * it: asked for "the result the customer gets", with only a product name and a
   * description of the object's shape to go on, it produced fluent Hebrew about
   * nothing in particular - "פיזור אחיד בכל פעם" on an electric food chopper. The
   * model that just searched the product up and read its listing is the one that
   * knows what it does, so it writes the line and the image model letters it.
   */
  headlineHe: string;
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
   * A short Hebrew alt text for each supplier photo, in the order they were sent.
   *
   * Asked here because this call already looks at every photo one by one; a
   * separate look per photo would cost a call each for one line of text. Always
   * exactly one entry per photo - an entry the model left out comes back empty,
   * and the caller falls back to the product name for it.
   */
  imageAltsHe: string[];
  /**
   * The store listing copy, in Hebrew, written here so WordPress does not pay for
   * a second model call to write it again. Sent as `generated_content`.
   */
  shortDescriptionHe: string;
  /** HTML, in the section order the store expects - see the prompt. */
  longDescriptionHe: string;
  tagsHe: string[];
  /** The sizes a shopper chooses between, written as shown. Empty for one size. */
  sizeOptions: string[];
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
  "- primaryFunction: ONE English sentence saying what this product actually DOES",
  "  for its owner - the job it performs, named as an action, not a category label.",
  "  'Chops vegetables, meat and herbs to an even texture in seconds at the press of",
  "  a button' - not 'kitchen appliance', not 'high-quality food preparation tool'.",
  "  The marketing images are built around this sentence, so name the action.",
  "- usageContext: 2-3 English sentences on WHERE and by WHOM this product is really",
  "  used: the actual place, the person who uses it, and how it is held, worn,",
  "  mounted or positioned while it does its job. Be specific and physical. A folding",
  "  beach mat is used outdoors on sand or grass, not on a living-room floor. A",
  "  child's motorcycle harness is worn by a child sitting behind an adult on a",
  "  moving motorcycle, strapping the two of them together. Give the REAL setting",
  "  even when the supplier photographed the product somewhere else or against a",
  "  blank studio background - a wrong answer here puts the product in the wrong",
  "  place in every image generated from it.",
  "- keyFeatures: TWO of the product's strongest CONCRETE selling points in English -",
  "  three only if the third is genuinely as strong as the other two. Each is a short",
  "  phrase carrying its real number and unit where it has one: '5 L stainless steel",
  "  bowl', '1200 W motor', 'four titanium-coated blades'.",
  "  These go onto one short line under a banner headline, so length is a hard",
  "  constraint, not a preference: the whole list together must read in about eight",
  "  words. Two strong points beat three, and three beat four every time - a line",
  "  that runs the width of the image is set in type too small to read.",
  "  Pick the points a shopper actually decides on. Only what you verified from the",
  "  photographs or from a listing you matched to this exact item, and never a vague",
  "  claim like 'high quality', 'multifunctional' or 'easy to use'.",
  "  NEVER invent a figure and never invent precision. Write the number the source",
  "  states, as it states it: if the listing says 40 cm, write 40 cm - not 41.6 cm.",
  "  A decimal you arrived at by converting between inches and centimetres is an",
  "  invented figure. When you are unsure of a measurement, leave the measurement out",
  "  and describe the feature without it.",
  "- keyFeaturesHe: the same points, in the same order, in Hebrew, written the way an",
  "  Israeli listing writes them.",
  ...UNIT_RULE.split("\n").map((line) => "  " + line),
  "  Each one must be a complete, readable Hebrew phrase that stands on its own. A",
  "  dangling single word is not a feature: 'נשיאה' on its own says nothing, where",
  "  'רצועת נשיאה' or 'נשיאה קלה' is a phrase. If a point cannot be said in a short",
  "  complete phrase, drop it rather than abbreviating it into a fragment.",
  "  'קערת נירוסטה 5 ליטר' and 'עוצמה 1200W' show the shape for one particular",
  "  appliance - use that shape on whatever THIS product's real specifications are,",
  "  never those words.",
  "  These strings get lettered onto a banner word for word, so keep each one short,",
  "  grammatical, and free of English apart from the units, brands and codes above.",
  "- headlineHe: the headline for that banner - 3 to 6 Hebrew words naming what THIS",
  "  product DOES for its owner, or the concrete result it gives them. Write the line",
  "  this particular product needs; there is no house phrase and no template to fill",
  "  in. Test what you wrote like this: could the same line sit unchanged on a",
  "  different product in a different category? If it could, it is wrong - write a",
  "  more specific one.",
  "  The examples below show the SHAPE of a right and a wrong answer for one",
  "  particular product. Never reuse their words. For an electric food chopper",
  "  'קיצוץ מהיר בלחיצת כפתור' is right, because it names the action the machine",
  "  performs and how little it asks of you; 'פיזור אחיד בכל פעם' is wrong because it",
  "  says nothing about the object, and 'הפתרון המושלם לבית' is wrong because it would",
  "  fit anything in the store. A different product needs a different line built the",
  "  same way: name its own action, its own result.",
  "  Natural everyday Hebrew that a shopper would actually say, in the plain register",
  "  a product listing is written in. No literary, slangy, archaic or unusual words,",
  "  even where one would be more colourful - if you would not find the word in an",
  "  ordinary online store listing, do not use it. No brand name, no price, no",
  "  exclamation mark, no full stop, no slogan, and nothing you did not verify.",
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
  "- imageAltsHe: one Hebrew alt text per supplied photograph, in the same order -",
  "  exactly as many entries as there are photographs. Each says what THAT photo",
  "  shows, for a shopper who cannot see it: the product (by its Hebrew name, short",
  "  form) and what is particular to this shot - the angle, the part in close-up,",
  "  the colour, the packaging, the accessory, the product in use. 5 to 12 words,",
  "  plain listing Hebrew, brand names and model codes left in Latin script. No",
  "  'תמונה של' or 'צילום של', no marketing claims, nothing you cannot see in it.",
  "- shortDescriptionHe: the store listing's short description, in Hebrew - one or",
  "  two sentences saying what the product is and its main appeal.",
  "- longDescriptionHe: the store listing's full description, in Hebrew, as HTML,",
  "  in exactly this order:",
  "    1. <p> an opening paragraph that hooks the shopper;",
  "    2. <p> a design paragraph - its look, colours and materials;",
  "    3. <p><strong>מאפיינים עיקריים</strong></p> followed by a <ul> of 3 to 6",
  "       <li>, each pairing one feature with the benefit it gives;",
  "    4. only if the dimensions are visible in the photographs or stated in a",
  "       listing you matched: <p><strong>מידות</strong></p> and the dimensions;",
  "    5. <p> a closing paragraph on where it is used and who it suits.",
  "  Every heading or label goes in <strong>. Describe only what the photographs",
  "  show or a matched listing states - never invent a specification, and never",
  "  mention that some information is missing. Never write a colour-chart number",
  "  ('#1', 'צבע 2') anywhere in this text.",
  "- tagsHe: 5 to 8 short Hebrew tags of 1 to 3 words each - the product type, the",
  "  room or use, the style, the material. No colour tags and no sentences.",
  "- sizeOptions: only when the product is offered in two or more sizes a shopper",
  "  chooses between - each size written exactly as the supplier shows it, e.g.",
  "  ['S', 'M', 'L'] or ['120x200 ס\"מ', '150x200 ס\"מ']. Otherwise an empty array.",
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
    primaryFunction: {
      type: "string",
      description:
        "One English sentence naming the job this product performs for its owner, " +
        "as an action rather than a category",
    },
    usageContext: {
      type: "string",
      description:
        "Where, by whom and how the product is really used - the actual setting " +
        "and the real user, not the one the supplier happened to photograph",
    },
    keyFeatures: {
      type: "array",
      description:
        "2-4 verified concrete selling points in English, each with its real " +
        "number and unit where it has one",
      items: { type: "string" },
    },
    keyFeaturesHe: {
      type: "array",
      description:
        "The same selling points in Hebrew, in the same order, banner-ready and " +
        "keeping digits and units",
      items: { type: "string" },
    },
    headlineHe: {
      type: "string",
      description:
        "3-6 Hebrew words naming what this product does or the result it gives, " +
        "specific enough that it could not sit on a different product",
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
    imageAltsHe: {
      type: "array",
      description:
        "One short Hebrew alt text per supplied photograph, in the order supplied, " +
        "saying what that particular photo shows",
      items: { type: "string" },
    },
    shortDescriptionHe: {
      type: "string",
      description: "Hebrew short description: what it is and its main appeal",
    },
    longDescriptionHe: {
      type: "string",
      description: "Hebrew HTML description in the section order the prompt sets",
    },
    tagsHe: {
      type: "array",
      description: "5-8 short Hebrew tags, no colours",
      items: { type: "string" },
    },
    sizeOptions: {
      type: "array",
      description: "Sizes a shopper chooses between, as shown; empty for one size",
      items: { type: "string" },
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
    "primaryFunction",
    "usageContext",
    "keyFeatures",
    "keyFeaturesHe",
    "headlineHe",
    "bestImageIndex",
    "colorVariants",
    "imageAltsHe",
    "shortDescriptionHe",
    "longDescriptionHe",
    "tagsHe",
    "sizeOptions",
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
 * Cleans a selling-point list: printable strings only, and never more of them
 * than the banner has room for.
 *
 * Capped rather than taken whole, because these are joined into one line under a
 * headline, and that line has to stay narrower than the headline above it. Three
 * short specs is already the width of a square image; the fourth is what pushes
 * the line out under the photograph and shrinks the type to fit.
 *
 * The prompt asks for two and allows three, so this cap is the backstop rather
 * than the target - a model that returns five gets the three it led with.
 */
const MAX_BANNER_FEATURES = 3;

function readFeatureList(raw: unknown): string[] {
  return readStringList(raw).slice(0, MAX_BANNER_FEATURES);
}

/** Non-empty trimmed strings, in the order given. */
function readStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter(Boolean);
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
    primaryFunction: (parsed.primaryFunction || "").trim(),
    usageContext: (parsed.usageContext || "").trim(),
    keyFeatures: readFeatureList(parsed.keyFeatures),
    keyFeaturesHe: readFeatureList(parsed.keyFeaturesHe),
    headlineHe: (parsed.headlineHe || "").trim(),
    bestImageIndex,
    colorVariants: readColorVariants(parsed.colorVariants, opts.imageUrls.length),
    // Lined up with the photos however many the model returned: padded with empty
    // entries or cut to length, so index N is always photo N.
    imageAltsHe: Array.from({ length: opts.imageUrls.length }, (_, i) => {
      const alt = Array.isArray(parsed.imageAltsHe) ? parsed.imageAltsHe[i] : "";
      return typeof alt === "string" ? alt.trim() : "";
    }),
    shortDescriptionHe: (parsed.shortDescriptionHe || "").trim(),
    longDescriptionHe: (parsed.longDescriptionHe || "").trim(),
    tagsHe: [...new Set(readStringList(parsed.tagsHe))].slice(0, 8),
    sizeOptions: [...new Set(readStringList(parsed.sizeOptions))],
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
  "- Everyday contemporary clothing suited to the setting - no traditional,",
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

/**
 * The house lettering - one typeface, one weight hierarchy, three colours - that
 * the enhancement stage re-letters a supplier photo's captions in.
 *
 * Written because the two halves of a gallery used to disagree. A generated
 * banner was always lettered to the store's own brief, while an enhanced supplier
 * photo was told to keep every caption "in the same style and colour as the
 * original" - so one listing carried the store's typography on the images it made
 * and a Chinese supplier's designer choices on the images it improved, side by
 * side, which is exactly how a shopper sees them.
 *
 * It restates BANNER_STYLE's typography and palette rather than being shared with
 * it, deliberately: BANNER_STYLE is a settled brief whose output is known, and
 * rewording it to fit both callers would have changed the banners too. The two
 * must be kept in step by hand - a change to the typeface or the palette below
 * belongs there as well.
 */
const HOUSE_LETTERING = [
  "- Typography: ONE typeface throughout - a clean, heavy, modern geometric Hebrew",
  "  sans-serif. Do not mix typefaces, do not use script, serif, handwritten or",
  "  decorative lettering, and do not outline, emboss or add shadow to the letters.",
  "- WEIGHT AND HIERARCHY: the headline is bold and clearly larger than every other",
  "  word around it. The subtitle under it is BOLD as well - the same heavy weight,",
  "  smaller in size only. Nothing is set in a light or thin weight anywhere.",
  "- COLOUR PALETTE - ONLY these three colours, for all text and for every graphic",
  "  element around it, alongside the product's own real colours:",
  "    black (#111111), white (#FFFFFF), burgundy red (#8A1538).",
  "  No other colour appears in any text, box, line, arrow, number or underline - no",
  "  blue, no green, no orange, no gold, no pastel.",
];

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
  "ADD NOTHING. You are translating an existing picture, not designing one. Do not",
  "add a single word, letter, icon, symbol, badge, arrow, line, box, panel, band or",
  "graphic that is not already in the photograph. The finished image contains exactly",
  "the same elements as the one you were given, in exactly the same places - no more.",
  "",
  "EMPTY SPACE STAYS EMPTY. This is where this instruction is most often broken.",
  "Supplier photographs frequently carry blank strips, coloured bands, borders,",
  "margins or panels with nothing in them, above or below the picture. They are not",
  "unfinished work and they are not yours to fill. A blank band stays a blank band,",
  "the same colour, the same height, with nothing written or drawn in it. Do not add",
  "a headline to it, do not add a row of feature icons with labels, do not add a",
  "strapline, a caption, a divider or a decorative mark. If a region of the image you",
  "were given holds no text, the same region holds no text when you are done.",
  "",
  "Text that is cut off at the edge of the image, or that clearly belongs to a",
  "screenshot of a web page - a navigation bar, a row of menu links, breadcrumbs, a",
  "button, a tab - is left exactly as photographed. Do not translate it, do not",
  "complete it, do not tidy it, and above all do not replace it with a headline of",
  "your own.",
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
  "- Keep each piece where it is and at the size it is, filling the same space in the",
  "  layout. You are re-lettering it, not moving it and not redesigning the image.",
  "- Hebrew reads right to left; lay each translated line out accordingly.",
  "",
  "- SET IT IN THE STORE'S HOUSE LETTERING, not the supplier designer's. The typeface",
  "  and the colours below are the same ones the store's own banners use, and this",
  "  photograph sits in the same gallery as those:",
  ...HOUSE_LETTERING,
  "- These lettering rules apply ONLY to the overlay captions you translate. Product",
  "  text is not restyled any more than it is retranslated - its own lettering,",
  "  colours and layout stay exactly as photographed.",
  "- WHICH COLOUR EACH CAPTION TAKES IS DECIDED BY ITS FONT SIZE, not by the colour",
  "  it happens to be in the photograph you were given. Sort the overlay captions by",
  "  how large they are set and colour them by that:",
  "    * The caption set in the LARGEST FONT SIZE is the HEADLINE. It is BLACK",
  "      (#111111) - always, whatever colour it is in the original.",
  "    * The caption set in the NEXT SMALLER FONT SIZE, placed below it, is the",
  "      SUBTITLE. It is BURGUNDY RED (#8A1538) - always, whatever colour it is in",
  "      the original.",
  "    * Everything smaller than those - feature labels, annotations, footnotes - is",
  "      BLACK.",
  "  The original colours carry no weight here: a headline that was red becomes",
  "  black, a subtitle that was grey or black becomes burgundy. The largest caption",
  "  is never burgundy, and the two are never the same colour as each other.",
  "- The one exception is legibility: a caption sitting over a genuinely dark part of",
  "  the photograph is set in WHITE instead, since black on dark cannot be read. Only",
  "  when the background truly demands it - a caption on a light background always",
  "  follows the size rule above.",
  "- Font sizes themselves do not change. Keep every caption at the size the original",
  "  layout set it, so the largest stays the largest; the house style decides how the",
  "  words are lettered and coloured, never how much room they take.",
  "",
  ...UNIT_RULE.split("\n"),
  "- Do NOT translate or transliterate brand names, logos, model codes or",
  "  certification marks (CE, UL, RoHS) - those stay exactly as they are.",
  "- Translate what is there and nothing else. No caption gains a word, and no empty",
  "  space gains a caption - see ADD NOTHING above, which overrides any sense that",
  "  the layout would look better with more copy in it.",
  "- Do not remove text that carries meaning. If a piece of overlay text is too small",
  "  or blurred to read reliably, leave it exactly as it is rather than guessing.",
  "- Overlay text already written in Hebrew needs no translation: keep its wording",
  "  exactly as it is, and re-letter it in the house style above like the rest.",
  "",
  "If the photograph has no overlay text at all - and most supplier photographs of a",
  "bare product have none - change no text whatsoever. Every word in the picture then",
  "belongs to the product, and the job is the quality pass and the recast alone. That",
  "is a complete and correct result: an image that comes back with no text in it, and",
  "any blank bands still blank, is exactly right. Adding Hebrew copy to fill it is a",
  "defect, not initiative.",
  "",
  "The result must look like the same photograph, taken with a better camera, shot",
  "with a local model, with any captions the original already carried now in Hebrew",
  "and lettered in the store's own typeface and colours - with every word that lives",
  "on the product itself completely unchanged, and with nothing in the picture that",
  "was not in the one you were given.",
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
 * The ADD NOTHING rule at the top is there for the mirror-image failure. A supplier
 * photograph is very often a crop of a listing page: a cropped nav bar along the
 * top, blank cream or pink bands above and below the picture. Told to write Hebrew
 * over a photograph and handed an empty band, the model read the band as unfinished
 * layout and finished it - a headline across the top strip where the nav bar had
 * been, a row of feature icons with invented Hebrew labels along the bottom. None
 * of that wording came from the supplier, so it is copy nobody wrote making claims
 * nobody checked, on the one image that is otherwise a faithful photo of the goods.
 * Hence the rule stated before the text brief rather than as a bullet inside it,
 * and hence the explicit "a blank band stays a blank band".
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
    "A photographic banner showing THIS product doing its job, in the real place it " +
    "is used, close enough that both the product and what it is for are obvious at a " +
    "glance - with a Hebrew headline naming what it does, a line of its real specs, " +
    "and a call-to-action button.",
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
  "  one short subtitle directly under the headline - and if there is one it occupies",
  "  exactly ONE line, never wrapping onto a second. Keep it short enough to fit on",
  "  that line at its size; shorten the wording rather than letting it wrap.",
  "- Background: a single flat, very light neutral colour (white or a barely-tinted",
  "  off-white). No gradients, no patterns, no scenery, no props that were not asked",
  "  for, no drop shadows behind the text.",
  "- Typography: ONE typeface for every word in the image - a clean, heavy, modern",
  "  geometric Hebrew sans-serif. The headline is bold and much larger than anything",
  "  else. Do not mix typefaces, do not use script, serif, handwritten or decorative",
  "  lettering, and do not outline, emboss or add shadow to the letters.",
  "- WEIGHT: the headline AND the subtitle are BOTH BOLD - the same heavy weight as",
  "  each other. The subtitle differs from the headline in size and colour only,",
  "  never in weight. Do not set the subtitle in a regular, book, light or thin",
  "  weight: a thin subtitle under a heavy headline is wrong, however elegant it",
  "  looks. Callout labels are bold too. Nothing in the image is set in a light",
  "  weight.",
  "- COLOUR PALETTE - the image may use ONLY these three colours for all text and",
  "  graphic elements, plus the product's own real colours:",
  "    black (#111111), white (#FFFFFF), burgundy red (#8A1538).",
  "  Which line takes which colour is decided by FONT SIZE alone. Compare the text",
  "  you are about to letter, measure which is set larger, and colour them by that -",
  "  not by what the words say, and not by the colour of any text in the reference",
  "  photograph:",
  "    * The text set in the LARGEST FONT SIZE in the image is the HEADLINE. It is",
  "      BLACK (#111111). Always black, whatever colour that text is in the",
  "      reference photograph.",
  "    * The text set in the NEXT SMALLER FONT SIZE, placed below it, is the",
  "      SUBTITLE. It is BURGUNDY RED (#8A1538). Always burgundy, whatever colour",
  "      that text is in the reference photograph.",
  "  The two are never both the same colour, and they are never the other way round:",
  "  burgundy never appears at the largest font size, and the largest font size is",
  "  never anything but black. If the image carries only one line of text, that line",
  "  is the headline and it is black.",
  "  Callout labels are black text in a white box with a thin black outline. No other",
  "  colour appears in any text, box, line, arrow, number or underline - no blue, no",
  "  green, no orange, no gold, no pastel.",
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
 * copy laid into an empty part of it.
 *
 * What it is NOT any more is a mood picture. The brief used to say the feeling was
 * the subject and that the product "does not have to dominate", and the pictures
 * that came back were exactly that: a relaxed person with soft eyes in a warm
 * living room, and somewhere in the frame an object you could not identify or work
 * out the use of. A folding beach mat was shot on a lounge floor; a child's
 * motorcycle harness was shot with no motorcycle and no child. Both are banners
 * for nothing in particular.
 *
 * So the order is fixed here: the product doing its job is the subject, the place
 * it is really used is the setting, and a person appears only when the product
 * needs one to be understood - and then they are shown using it, not enjoying it.
 * The two things a stranger must be able to say after two seconds are what the
 * object is and what it is for.
 *
 * The message still works by implication rather than accusation: the picture and
 * the headline show the resolved state, never the problem. That part was never
 * what was broken.
 */
const NAS_BANNER_STYLE = [
  "LAYOUT AND STYLE - follow these exactly, they are a house style:",
  "",
  "THE PHOTOGRAPH:",
  "- This is a PHOTOGRAPH first, not a graphic. A real, natural, well-lit scene fills",
  "  the ENTIRE frame, edge to edge. No flat colour panel, no studio backdrop, no",
  "  cut-out product floating on a background.",
  "- THE SUBJECT IS THE PRODUCT DOING ITS JOB. Not a mood, not a feeling, not a",
  "  lifestyle. The picture has one job: someone glancing at it for two seconds must",
  "  be able to say what this object is and what it is for.",
  "- The product is the largest and sharpest thing in the photograph, in clear focus,",
  "  unobstructed, shown from an angle where its shape reads. It fills a substantial",
  "  part of the frame - roughly a third of the image or more. Never small, never",
  "  half out of frame, never blurred into the background, never hidden behind a",
  "  person, a hand or a prop, and never merely 'present in the scene'.",
  "- Show it MID-USE - actually performing the task it exists for, at the moment that",
  "  task is most legible. If it holds something, it is holding it. If it cuts,",
  "  chops, cleans, charges, lights, carries or supports something, that is happening",
  "  in the picture. If it is worn or mounted, it is worn or mounted, on or to the",
  "  thing it attaches to, the right way round.",
  "- THE SETTING is the real place this product is used, taken from the usage notes",
  "  given above - not a generic living room. Outdoor products are outdoors, kitchen",
  "  products are in a kitchen, vehicle products are on or in the vehicle, bathroom",
  "  products are in a bathroom. Include whatever else has to be in shot for the use",
  "  to make sense: the motorcycle, the sand, the countertop, the wall it mounts to.",
  "  A product photographed in the wrong place makes the whole banner useless, so",
  "  when the usage notes and the reference photograph disagree, follow the notes.",
  "- Composition: the product and its action sit in the RIGHT half of the frame. The",
  "  LEFT half is the calmer, emptier part of the scene, and all text goes there.",
  "  Never place text over the product or over a face.",
  "- Legibility: lay a soft dark gradient over the upper LEFT of the photograph,",
  "  deepest in the top-left corner and fading away to nothing by the middle of the",
  "  image and again towards the bottom. It must read as shadow falling across a",
  "  photograph - never as a solid box, panel, rectangle or hard edge. The fade is",
  "  gradual across a wide distance: at no point is there a visible line, seam or",
  "  step where the darkened part meets the bright part of the picture.",
  "",
  "THE TEXT BLOCK - all of it in the left half, over the darkened area:",
  "- The headline and the spec line share ONE common right-hand edge, at about",
  "  three-fifths of the way across the image from the left. Hebrew reads right to",
  "  left, so both are flush to that right edge and run leftwards.",
  "- Neither line may be wider than that: the whole text block stays inside the left",
  "  three-fifths of the image and inside the darkened area. Nothing runs on into the",
  "  bright part of the photograph, and nothing runs off the edge. If a line will not",
  "  fit, set it smaller within the sizes given - never widen the block to hold it.",
  "- 1. HEADLINE: 3-6 Hebrew words broken across exactly TWO lines, starting near the",
  "     top of the image. Very large and heavy - by far the biggest text in the",
  "     picture, each line roughly a twelfth of the image height. Tight line spacing,",
  "     the two lines sitting close together. Warm off-white cream, close to #F2EDE7.",
  "     The exact words are given to you above - letter them, do not write your own.",
  "- 2. SPEC LINE: one short Hebrew line directly beneath the headline, carrying this",
  "     product's own specifications, each separated from the next by a thin vertical",
  "     bar. Regular weight, much smaller than the headline - roughly a third of its",
  "     size - in the same cream, flush to the same right edge. No full stop at the",
  "     end. It must be clearly SHORTER than the headline above it and must sit",
  "     entirely within the darkened area; it never stretches across the image. The",
  "     exact wording is given to you above: copy that, character for character,",
  "     keeping every digit, unit and bar as written. Write nothing here that was not",
  "     given to you, and do not pad the line out to fill the width.",
  "- 3. CALL-TO-ACTION BUTTON, below the spec line and set well to the LEFT of",
  "     it, near the left edge of the image rather than under the text's right edge:",
  "     a rectangular OUTLINE only - a thin cream border, corners square or barely",
  "     rounded, completely transparent inside so the photograph shows through. Never",
  "     filled with colour. Inside it, centred, the Hebrew words 'קנה עכשיו' in the",
  "     same cream at the spec line's size and weight, with generous space",
  "     between the words and the border.",
  "- 4. ARROW: ONE thin, hand-drawn, gently curving arrow in the same cream. It starts",
  "     just below the LEFT end of the spec line, curves down and to the left,",
  "     and its single arrowhead points at the right-hand side of the button. Thin",
  "     line, no thicker than the button's border. One arrow only - no other arrows,",
  "     lines, flourishes or decoration anywhere in the image.",
  "",
  "PEOPLE - only if the product needs one:",
  "- Include a person ONLY when the product cannot be understood without one: it is",
  "  worn, held, carried, ridden in, or operated by hand. A product that works on its",
  "  own - an appliance on a counter, a mat on the ground, a light on a wall - is",
  "  shown on its own, and the banner is better for it.",
  "- When a person is in the picture they are USING the product, hands on it, engaged",
  "  in the task. Not posing beside it, not admiring it, not relaxing near it, and",
  "  not gazing softly into the distance while it sits nearby.",
  "- They are the supporting element, never the subject. Frame them so the product",
  "  stays the biggest and clearest thing in the picture - hands and torso, cropped",
  "  at the shoulders, or turned towards what they are doing. A face is optional and",
  "  a full portrait is wrong.",
  "- If the product is used ON or FOR a specific person - a child, a baby, a pet -",
  "  that is who must appear, doing what they really do with it. A child's harness",
  "  needs the child wearing it.",
  "",
  "TYPOGRAPHY AND COLOUR:",
  "- ONE clean, modern, geometric Hebrew sans-serif for every word in the image. The",
  "  headline is heavy; the spec line and the button label are regular weight.",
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
  "THE MESSAGE - what this banner has to communicate:",
  "- In order: WHAT this product is, WHAT it does, and the concrete benefit of that.",
  "  Everything in the picture and everything in the copy serves those three.",
  "- The headline names the product's own function or the specific result it gives.",
  "  It must be a line that could not be moved onto a different product in a",
  "  different category. A generic promise - a perfect solution, a better home, an",
  "  even result every time - is a failed headline even when the Hebrew is beautiful.",
  "- The spec line carries the product's strongest verified specifications, the real",
  "  numbers, so the promise is believable. Never invent a figure, and never state a",
  "  capacity, wattage, size or count that was not given to you.",
  "- The picture carries the same message the copy does. A viewer who cannot read",
  "  Hebrew should still learn what the product is and what it does from the",
  "  photograph alone, and a viewer who reads only the headline should recognise the",
  "  object underneath it as the thing that line is about.",
  "- Show the resolved state, never the problem: no discomfort, no mess, no damage, no",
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
  "- Where a headline was given to you word for word above, add the digits into",
  "  that line rather than writing a new headline around them. Adding them is the",
  "  only change to it you are permitted: keep every other word exactly as given.",
  '- Write the digits exactly as 1+1. Never spell them out in Hebrew letters,',
  '  never as "2", and never as a price or a percentage.',
  "- Put ONE box in a corner of the image - a solid, clearly bounded panel that",
  "  sits on top of the photograph, in the palette already given.",
  "- Make that box LARGE: it spans between a third and a half of the width of",
  "  the image, and it is tall enough that its text nearly fills it, with only",
  "  a comfortable margin inside. It is a headline-weight element of the design,",
  "  not a caption, a footnote, a watermark or a small print disclaimer.",
  "- Its text is the second-largest text on the image: clearly smaller than the",
  "  headline, clearly LARGER than the spec line and than any button or",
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
    "Lead on the product's main function, shown being performed in the real place " +
      "this product is used.",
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
  /** What the product does, as one sentence. Empty on rows researched before it
   *  was asked for; the prompt then falls back to the name and the appearance. */
  primaryFunction?: string;
  /** Where and by whom it is really used. Decides the setting of a banner, so a
   *  product researched before this existed gets a weaker one. */
  usageContext?: string;
  /** Verified selling points in English, for the model's understanding. */
  keyFeatures?: string[];
  /** The same points in Hebrew, lettered onto the banner verbatim. */
  keyFeaturesHe?: string[];
  /** The Hebrew banner headline research wrote, lettered onto the banner
   *  verbatim. Empty means the image model has to compose one itself. */
  headlineHe?: string;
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
 * What the product does and where it is used, for the image model.
 *
 * The gap this fills is the one that produced a beach mat on a living-room floor.
 * `appearance` describes the object well enough to draw it, and an image model
 * given nothing else will place it in the most statistically ordinary setting it
 * knows - which is a warm living room, whatever the product is. Naming the real
 * function and the real setting is the whole fix; the banner style then has
 * something concrete to build a scene around.
 *
 * Empty for products researched before these fields existed, in which case the
 * prompt reads exactly as it did before.
 */
function productFactsBlock(product: ProductContext): string[] {
  const facts: string[] = [];

  if (product.primaryFunction) {
    facts.push("WHAT IT DOES - the job this product performs:", product.primaryFunction, "");
  }
  if (product.usageContext) {
    facts.push(
      "WHERE AND HOW IT IS USED - this is the real setting, use it rather than",
      "inventing one, even if the reference photograph was shot somewhere else:",
      product.usageContext,
      ""
    );
  }
  if (product.keyFeatures?.length) {
    facts.push(
      "ITS VERIFIED FEATURES - the only specifications you may rely on. Do not",
      "invent, round or add to them:",
      ...product.keyFeatures.map((feature) => `- ${feature}`),
      ""
    );
  }

  return facts;
}

/**
 * The exact Hebrew copy the NAS banner has to letter, when research wrote it.
 *
 * Given word for word rather than described, on the same reasoning as the deal
 * box: gpt-image-2 reproduces a supplied string well and composes Hebrew copy
 * badly, and the copy is the half of this banner that was going wrong. When
 * research produced nothing - an older product row - this returns nothing and
 * the style block's own instructions stand, which is the previous behaviour.
 */
function nasBannerCopy(product: ProductContext): string[] {
  const lines: string[] = [];

  if (product.headlineHe) {
    lines.push(
      "THE HEADLINE - write exactly this Hebrew line and nothing else, broken across",
      "two lines wherever it reads naturally. Copy it character for character. Do not",
      "translate it, reword it, shorten it, extend it or add punctuation to it:",
      `  ${product.headlineHe}`,
      // The offer is the one permitted edit, and it has to be named here as well
      // as in the deal block: a headline given "character for character" and then
      // asked further down to carry a "1+1" is a contradiction, and the model
      // resolves contradictions by picking one instruction and dropping the other.
      ...(product.isOnePlusOne
        ? [
            "The ONE change you may make to it is inserting the offer - see THE OFFER",
            "below for where the digits go. Nothing else about the line changes.",
          ]
        : []),
      ""
    );
  }

  if (product.keyFeaturesHe?.length) {
    lines.push(
      "THE SPEC LINE - write exactly this, character for character, keeping every",
      "digit, unit and separator as given:",
      `  ${product.keyFeaturesHe.join(" | ")}`,
      ""
    );
  }

  return lines;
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
    // What the object DOES and where it is used, kept apart from what it looks
    // like. Every kind benefits - a product_use shot has the same problem the
    // banner had, being asked to show "its main task" with nothing saying what
    // that task is - so this block is not conditional on the kind.
    ...productFactsBlock(product),
    "The product must look exactly like the one in the reference photograph - same",
    "shape, colour, proportions, logos and details. Do not redesign it, do not",
    "invent features it does not have, and do not add branding it does not carry.",
    "Copy the PRODUCT from the reference and nothing else: not its background, not",
    "its styling, and not any person or hand appearing in it.",
    "",
    "TEXT RULES - these are strict:",
    "- Every word you write must be in HEBREW. No English words, phrases or",
    "  sentences anywhere in the image.",
    "",
    UNIT_RULE,
    "",
    "- Keep the headline to about 3-6 words, and any other line of text to 2-5 words.",
    "  A line this brief gives you word for word is exempt: write that one in full.",
    "- Hebrew reads right to left - lay text out accordingly, and right-align it.",
    `- If a product name is shown, use exactly: ${product.productNameHe}`,
    "- Prefer fewer words. Leaving a label out is better than writing one with",
    "  wrong or garbled text.",
  ];

  if (kind === "nasbanner") {
    // Its own treatment: a photograph carrying copy, rather than BANNER_STYLE's
    // product-on-a-flat-background layout. The message comes first because it is
    // what the picture has to be built around, then the words to letter, then the
    // layout that places them.
    lines.push("", NAS_BANNER_MESSAGE, "", ...nasBannerCopy(product), NAS_BANNER_STYLE);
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
