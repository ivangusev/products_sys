import fs from "fs";
import path from "path";
import { ImageKind, ImageTag } from "../../src/types.js";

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
 * Only the first three are produced now; size/color/installation remain so old
 * rows still resolve a tag. Keep this in step with KIND_BRIEFS.
 */
const KIND_HAS_TEXT: Record<ImageKind, boolean> = {
  main: false,
  lifestyle: false,
  product_use: false,
  feature: true, // headline + callout labels
  size: true,
  color: true,
  installation: true,
};

/**
 * The categorization tag a generated image gets: one that carries copy is a
 * banner, one that is purely a scene is lifestyle.
 */
export const tagForGeneratedKind = (kind: ImageKind): ImageTag =>
  KIND_HAS_TEXT[kind] ? "banner" : "lifestyle";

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

/** Image results returned by the web_search tool, when it was asked for images. */
function readSearchImages(body: any): SearchImage[] {
  if (!Array.isArray(body?.output)) return [];

  const found: SearchImage[] = [];
  for (const item of body.output) {
    if (item?.type !== "web_search_call" || !Array.isArray(item.results)) continue;
    for (const result of item.results) {
      if (result?.type !== "image_result" || typeof result.image_url !== "string") continue;
      found.push({
        imageUrl: result.image_url,
        sourceUrl: result.source_website_url || "",
        caption: result.caption || "",
      });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Stage 1 - research
// ---------------------------------------------------------------------------

export interface SearchImage {
  imageUrl: string;
  sourceUrl: string;
  caption: string;
}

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
  /** Hebrew, hyphen-separated, no extension. The stem for generated filenames. */
  seoNameHe: string;
  /** Candidates named by the model, plus everything the search tool returned. */
  candidateImages: SearchImage[];
  /**
   * What this call cost. Research runs web search over every supplier photo, so
   * it is not a rounding error against the image calls - and it produces no
   * image row, so it would be invisible if the totals were summed from images.
   */
  usage: CallUsage;
}

const RESEARCH_PROMPT = [
  "You are cataloguing a product for an Israeli e-commerce store built on WooCommerce.",
  "",
  "The attached photographs are ALL the raw supplier images of ONE single product,",
  "shot from different angles and including any packaging or accessory shots.",
  "",
  "Do this:",
  "1. Examine EVERY photograph, not just the first. Read every legible detail across",
  "   the whole set: brand marks, model numbers, barcodes, printed text on the item",
  "   or its box, port layouts, button arrangements, connector types, materials,",
  "   shape. A model number often appears on only one shot - the rating plate, the",
  "   underside, or the packaging - so the decisive detail may be in the last image.",
  "2. Combine what you learned from all of them into one identification.",
  "3. Use web search to find this EXACT product online (manufacturer pages, retailer",
  "   listings, marketplaces). Search with the brand and model you read off the item.",
  "4. Report what you found.",
  "",
  "Rules:",
  "- productNameEn: concise retail-ready English name, at most 70 characters.",
  "  Describe the product itself - never the photo, background or lighting.",
  "- productNameHe: the name as an Israeli shopper would actually search for it.",
  "  Translate the descriptive words into Hebrew, but leave brand names, model codes,",
  "  units and measurements in their original Latin form - Israeli product listings",
  "  are written that way, e.g. 'מברגה Bosch GSR 18V-50'. Never transliterate a brand",
  "  into Hebrew letters, and never translate a model code.",
  "- confidence: 'high' if you located this exact model online and are certain the",
  "  item in the photos is the same one, 'medium' if you found the product family",
  "  but not the exact variant, 'low' if the item is generic or unbranded and you",
  "  could not confirm it. Report this honestly - it is recorded against the product",
  "  so a human can tell how much to trust the result.",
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
  "- seoNameHe: a search-engine-friendly file name in Hebrew for this product,",
  "  hyphen-separated, no file extension, 3-7 words. Brand names and model codes",
  "  stay in Latin script. Example for a Bosch window vacuum:",
  "  שואב-חלונות-Bosch-GlassVAC",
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
    searchQueryUsed: { type: "string" },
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
    seoNameHe: {
      type: "string",
      description: "Hebrew hyphen-separated SEO file name stem, no extension",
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
    "seoNameHe",
  ],
  additionalProperties: false,
};

/**
 * Identifies the product and locates it online.
 *
 * Note what this is NOT: a reverse image search. No such API exists here. The
 * model reads the photographs, forms a text query from what it can see, and
 * searches with that. An unbranded generic item therefore searches on a
 * description rather than a model number, and the images that come back are
 * whatever matched that description - which is why harvested images are tagged
 * "web search" rather than presented as confirmed photos of this exact product.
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
      tools: [
        {
          type: "web_search",
          // Image results are what make "collect the best images" possible at
          // all - without this the tool returns prose and citations only.
          search_content_types: ["image", "text"],
          image_settings: { max_results: 8, caption: true },
        },
      ],
      include: ["web_search_call.results"],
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

  const parsed = readStructuredOutput<Omit<ResearchResult, "candidateImages">>(body);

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
    seoNameHe: (parsed.seoNameHe || "").trim(),
    bestImageIndex,
    usage: { durationMs: Date.now() - startedAt, tokens: readUsage(body) },
    // Taken from the tool results rather than from the model's prose: URLs a
    // model retypes are frequently subtly wrong, while these are the exact
    // strings the search tool returned.
    candidateImages: readSearchImages(body),
  };
}

// ---------------------------------------------------------------------------
// Stage 4 - enhancement
// ---------------------------------------------------------------------------

const ENHANCE_PROMPT = [
  "Enhance this product photograph for an Israeli online store listing. Two jobs:",
  "improve the image quality, and translate the overlaid captions into Hebrew.",
  "",
  "Improve the image quality: increase sharpness and fine detail, reduce noise,",
  "grain and JPEG artefacts, correct exposure and white balance, make the colours",
  "accurate and the lighting even. Clean up dust specks, watermarks and price",
  "stickers.",
  "",
  "Keep the photograph itself as it is. Do not restyle it, do not relight it as a",
  "studio shot, do not replace or remove the background, and do not move, rotate or",
  "recompose the product. The framing and the setting stay the same.",
  "",
  "Do NOT change the product. Preserve exactly: its shape and proportions, every logo",
  "and brand mark, the number and position of every button, port, vent and connector,",
  "the colour, the material and the finish.",
  "",
  "TRANSLATE THE OVERLAY TEXT ONLY. This image is for an Israeli store.",
  "",
  "Translate into HEBREW only the graphic text laid over the photograph - marketing",
  "captions, feature callouts, arrows and banners, annotation labels: wording that a",
  "designer added on top of the picture and that does not physically exist in the",
  "scene.",
  "",
  "Leave ALL text that is physically part of what was photographed exactly as it is,",
  "in its original language. That means anything printed, moulded, engraved, etched or",
  "stickered onto the product itself, its controls, its rating plate or its packaging.",
  "Someone buying this receives the real object with that original wording on it, so",
  "changing it would misrepresent the item.",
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
  "",
  "If the photograph has no overlay text at all, change no text whatsoever - just",
  "improve the image quality.",
  "",
  "The result must look like the same photograph, taken with a better camera, with any",
  "added-on captions now in Hebrew.",
].join("\n");

/**
 * Improves a supplier photo and puts its overlaid captions into Hebrew, via
 * gpt-image-2.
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
// "remove the price sticker") and it is sent as-is - there is no house prompt
// to follow, unlike enhanceImage or generateMarketingImage above.
// ---------------------------------------------------------------------------

/**
 * Edits one existing image using a user-supplied instruction, via gpt-image-2.
 * Same "edit" mechanics as enhanceImage, but the prompt comes from the person
 * looking at the image rather than being fixed by the pipeline.
 */
export async function improveImageWithPrompt(opts: {
  apiKey: string;
  imageModel: string;
  image: ImageInput;
  prompt: string;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string; usage: CallUsage }> {
  const { bytes, usage } = await imageTransport({
    apiKey: opts.apiKey,
    model: opts.imageModel,
    prompt: opts.prompt,
    images: [opts.image],
    signal: opts.signal,
  });

  return { bytes, prompt: opts.prompt, usage };
}

// ---------------------------------------------------------------------------
// Stage 5 - generation
// ---------------------------------------------------------------------------

/**
 * What each generated image shows.
 *
 * Three kinds, not seven. The old set had the research model choose between
 * size charts, colour grids and installation sequences per product, which meant
 * a lot of machinery deciding which specialised layout a product deserved - and
 * those layouts are the ones image models render worst, being dense with small
 * text. The listing wants product-in-use shots, lifestyle scenes and promotional
 * banners; that is what these are.
 *
 * size/color/installation keep briefs only so the Record stays total - nothing in
 * GENERATED_KINDS refers to them any more.
 */
const KIND_BRIEFS: Record<ImageKind, string> = {
  main: "A clean hero shot of the product on a plain background.",
  lifestyle:
    "The product sitting naturally in a realistic Israeli home or workplace, in warm " +
    "natural light, as part of the room rather than the subject of a catalogue shot. " +
    "A person may be partially in frame. No text of any kind.",
  product_use:
    "A clear demonstration of the product performing its main task, close enough that " +
    "what it does is immediately obvious. Hands may be in frame using it. No text.",
  feature:
    "A promotional banner: the product shown large and clearly, a bold Hebrew headline " +
    "across the top naming its single most compelling selling point, and one or two " +
    "small outlined callout labels placed beside the exact parts they describe.",
  size: "The product beside a familiar everyday object for scale.",
  color: "A tidy row of the product in the colour variants it is sold in.",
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
  "- No logos, badges, price tags, star ratings, seals, sale stickers, borders or",
  "  watermarks of any kind.",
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

/** Everything research learned that helps the image model draw the right object. */
export interface ProductContext {
  productNameEn: string;
  productNameHe: string;
  brand: string;
  modelCode: string;
  /** The visual description research wrote. May be empty on older runs. */
  appearance: string;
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
  variant = 0
): string {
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
    "",
    "TEXT RULES - these are strict:",
    "- Every word you write must be in HEBREW. No English words, phrases or",
    "  sentences anywhere in the image.",
    "- The only exception is brand names, model codes and units (18V, 500ml, USB-C),",
    "  which stay in their original Latin form exactly as they appear on the product.",
    "  Do not transliterate them into Hebrew letters.",
    "- Keep the headline to about 3-6 words and each callout label to 2-4 words.",
    "- Hebrew reads right to left - lay text out accordingly, and right-align it.",
    `- If a product name is shown, use exactly: ${product.productNameHe}`,
    "- Prefer fewer words. Leaving a label out is better than writing one with",
    "  wrong or garbled text.",
  ];

  if (KIND_HAS_TEXT[kind]) {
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

  return lines.join("\n");
}

/** Generates one new marketing image, seeded with a real photo of the product. */
export async function generateMarketingImage(opts: {
  apiKey: string;
  imageModel: string;
  kind: ImageKind;
  /** Which repeat of this kind within the set, so repeats differ from each other. */
  variant?: number;
  product: ProductContext;
  /** The reference photo research picked as the clearest view of the product. */
  reference: ImageInput;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string; usage: CallUsage }> {
  const prompt = buildGenerationPrompt(opts.kind, opts.product, opts.variant ?? 0);

  const { bytes, usage } = await imageTransport({
    apiKey: opts.apiKey,
    model: opts.imageModel,
    prompt,
    images: [opts.reference],
    signal: opts.signal,
  });

  return { bytes, prompt, usage };
}
