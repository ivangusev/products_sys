import fs from "fs";
import path from "path";
import { ImageKind, ImageTag, GENERATED_KINDS } from "../../src/types.js";

// Every OpenAI Responses API call the enrichment pipeline makes.
//
// Plain fetch rather than an SDK: the project already avoids provider SDKs (it
// dropped @google/genai for the same reason), and these are a handful of requests
// against a stable endpoint.

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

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
//
// Declared up here rather than beside the generation prompts they describe:
// RESEARCH_PROMPT is a module-level const that interpolates BANNER_KINDS, so
// defining these lower down puts them in the temporal dead zone and the module
// throws on import.
// ---------------------------------------------------------------------------

/**
 * Whether a generated image is expected to carry Hebrew copy.
 *
 * Derived from the briefs in KIND_BRIEFS rather than by inspecting the finished
 * picture: the brief is the instruction we send, so it is the thing that decides.
 * Reading it back off the image would mean an extra vision call per generated
 * image - four more paid requests per run - to re-learn what we specified.
 *
 * Keep this in step with KIND_BRIEFS: if a brief stops asking for a headline or
 * captions, its flag here has to change too.
 */
const KIND_HAS_TEXT: Record<ImageKind, boolean> = {
  main: false,
  lifestyle: false,
  product_use: false,
  feature: true, // headline + callout labels
  size: true, // headline + dimension labels
  color: true, // headline + colour labels
  installation: true, // headline + numbered step captions
};

/**
 * The categorization tag a generated image gets: one that carries copy is a
 * banner, one that is purely a scene is lifestyle.
 */
export const tagForGeneratedKind = (kind: ImageKind): ImageTag =>
  KIND_HAS_TEXT[kind] ? "banner" : "lifestyle";

/** The kinds that produce a banner, in the order to fall back through. */
export const BANNER_KINDS: ImageKind[] = GENERATED_KINDS.filter((k) => KIND_HAS_TEXT[k]);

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

/** Pulls the base64 image out of an image_generation tool result. */
function readGeneratedImage(body: any): Buffer {
  const call = Array.isArray(body?.output)
    ? body.output.find((item: any) => item.type === "image_generation_call")
    : null;

  if (!call || typeof call.result !== "string" || call.result.length === 0) {
    // A refusal on an image request shows up as a plain message instead.
    const message = Array.isArray(body?.output)
      ? body.output.find((item: any) => item.type === "message")
      : null;
    const refusal = message?.content?.find((c: any) => c?.type === "refusal");
    if (refusal) {
      throw new OpenAiError(`Model refused to generate the image: ${refusal.refusal}`);
    }
    throw new OpenAiError("OpenAI did not return an image");
  }

  return Buffer.from(call.result, "base64");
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

/** One marketing image the model thinks is worth generating, and its filename. */
export interface SuggestedImage {
  kind: ImageKind;
  /** Hebrew, hyphen-separated, no extension. Becomes the file name on disk. */
  seoNameHe: string;
}

export interface ResearchResult {
  productNameEn: string;
  productNameHe: string;
  brand: string;
  modelCode: string;
  confidence: "high" | "medium" | "low";
  searchQueryUsed: string;
  sourceUrls: string[];
  suggestedImages: SuggestedImage[];
  /** Candidates named by the model, plus everything the search tool returned. */
  candidateImages: SearchImage[];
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
  "- suggestedImages: choose at most 4 marketing image types that would actually",
  `  help sell THIS product, from: ${GENERATED_KINDS.join(", ")}.`,
  "  Skip any that make no sense for it (no installation diagram for a t-shirt).",
  `  At least 2 of your choices MUST come from: ${BANNER_KINDS.join(", ")} - these are`,
  "  the ones that carry selling copy, and every listing needs at least two.",
  "  For each one also give seoNameHe: a search-engine-friendly file name in Hebrew",
  "  describing that specific image and this product, hyphen-separated, no file",
  "  extension, 3-7 words. Brand names and model codes stay in Latin script.",
  "  Example for a feature shot of a Bosch window vacuum:",
  "  שואב-חלונות-Bosch-GlassVAC-מיכל-נשלף",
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
    suggestedImages: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: GENERATED_KINDS },
          seoNameHe: {
            type: "string",
            description:
              "Hebrew hyphen-separated SEO file name for this image, no extension",
          },
        },
        required: ["kind", "seoNameHe"],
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
    "suggestedImages",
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

  return {
    ...parsed,
    productNameEn: parsed.productNameEn.trim(),
    productNameHe: (parsed.productNameHe || "").trim(),
    confidence: parsed.confidence || "low",
    sourceUrls: Array.isArray(parsed.sourceUrls) ? parsed.sourceUrls : [],
    suggestedImages: (Array.isArray(parsed.suggestedImages) ? parsed.suggestedImages : [])
      .filter((s: any) => GENERATED_KINDS.includes(s?.kind))
      .map((s: any) => ({
        kind: s.kind as ImageKind,
        seoNameHe: typeof s.seoNameHe === "string" ? s.seoNameHe.trim() : "",
      })),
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
  model: string;
  imageModel: string;
  imageDataUrl: string;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string }> {
  const body = await transport(
    {
      model: opts.model,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: ENHANCE_PROMPT },
            { type: "input_image", image_url: opts.imageDataUrl, detail: "high" },
          ],
        },
      ],
      tools: [
        {
          type: "image_generation",
          model: opts.imageModel,
          // Force editing: with "auto" the model sometimes invents a fresh image
          // instead of working from the photo, which is exactly what must not
          // happen when the point is to preserve the real product.
          action: "edit",
          size: "1024x1024",
          quality: "high",
        },
      ],
    },
    { apiKey: opts.apiKey, signal: opts.signal }
  );

  return { bytes: readGeneratedImage(body), prompt: ENHANCE_PROMPT };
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
  model: string;
  imageModel: string;
  imageDataUrl: string;
  prompt: string;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string }> {
  const body = await transport(
    {
      model: opts.model,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: opts.prompt },
            { type: "input_image", image_url: opts.imageDataUrl, detail: "high" },
          ],
        },
      ],
      tools: [
        {
          type: "image_generation",
          model: opts.imageModel,
          // Force editing the supplied photo rather than inventing a fresh one -
          // the whole point is to change THIS image, not replace it.
          action: "edit",
          size: "1024x1024",
          quality: "high",
        },
      ],
    },
    { apiKey: opts.apiKey, signal: opts.signal }
  );

  return { bytes: readGeneratedImage(body), prompt: opts.prompt };
}

// ---------------------------------------------------------------------------
// Stage 5 - generation
// ---------------------------------------------------------------------------

const KIND_BRIEFS: Record<ImageKind, string> = {
  main: "A clean hero shot of the product on a plain background.",
  lifestyle:
    "The product in a realistic Israeli home or workplace setting, in natural light, " +
    "being used as intended, with a person only partially in frame if at all.",
  product_use:
    "A clear demonstration of the product performing its main task, close enough that " +
    "what it does is immediately obvious.",
  feature:
    "The product shown large and clearly, with a bold Hebrew headline across the top " +
    "naming its single most important feature, and one or two small outlined callout " +
    "labels placed beside the exact parts they describe.",
  size:
    "The product beside a familiar everyday object for scale, with a bold Hebrew " +
    "headline across the top and small outlined labels giving the real dimensions.",
  color:
    "A tidy, evenly spaced row or grid of the product in the colour variants it is " +
    "sold in, with a bold Hebrew headline across the top and a short Hebrew colour " +
    "label under each variant.",
  installation:
    "A simple, uncluttered sequence of two to four numbered steps showing how the " +
    "product is installed or set up, with a bold Hebrew headline across the top and " +
    "one short Hebrew caption per step.",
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

/** Builds the prompt for one generated marketing image. Exported for testing. */
export function buildGenerationPrompt(
  kind: ImageKind,
  productNameEn: string,
  productNameHe: string
): string {
  const lines = [
    `Create a marketing image for an Israeli online store selling: ${productNameEn}.`,
    "",
    `Image type: ${KIND_BRIEFS[kind]}`,
    "",
    "The product must look exactly like the one in the reference photograph - same",
    "shape, colour, proportions, logos and details. Do not redesign it.",
    "",
    "TEXT RULES - these are strict:",
    "- Every word you write must be in HEBREW. No English words, phrases or",
    "  sentences anywhere in the image.",
    "- The only exception is brand names, model codes and units (18V, 500ml, USB-C),",
    "  which stay in their original Latin form exactly as they appear on the product.",
    "  Do not transliterate them into Hebrew letters.",
    "- Keep the headline to about 3-6 words and each callout label to 2-4 words.",
    "- Hebrew reads right to left - lay text out accordingly, and right-align it.",
    `- If a product name is shown, use exactly: ${productNameHe}`,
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
  model: string;
  imageModel: string;
  kind: ImageKind;
  productNameEn: string;
  productNameHe: string;
  referenceImageDataUrl: string;
  signal: AbortSignal;
}): Promise<{ bytes: Buffer; prompt: string }> {
  const prompt = buildGenerationPrompt(
    opts.kind,
    opts.productNameEn,
    opts.productNameHe
  );

  const body = await transport(
    {
      model: opts.model,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_text", text: "Reference photograph of the actual product:" },
            { type: "input_image", image_url: opts.referenceImageDataUrl, detail: "high" },
          ],
        },
      ],
      tools: [
        {
          type: "image_generation",
          model: opts.imageModel,
          // A new scene, not an edit of the reference - the reference is there
          // for product fidelity, not as the canvas.
          action: "generate",
          size: "1024x1024",
          quality: "high",
        },
      ],
    },
    { apiKey: opts.apiKey, signal: opts.signal }
  );

  return { bytes: readGeneratedImage(body), prompt };
}
