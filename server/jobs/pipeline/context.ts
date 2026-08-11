import { JobStage, ImageKind, Product } from "../../../src/types.js";
import { ImageDeliveryMode } from "../../../db/settings.js";
import { ResearchResult, imageToDataUrl, imageToPublicUrl } from "../openai.js";
import { DownloadedImage } from "../images.js";

// Shared plumbing for the six enrichment stages.
//
// Each stage is a plain async function taking (ctx, state). They are separate
// modules so a stage can be exercised on its own, and so the ordering logic in
// index.ts reads as the sequence it actually is.

/**
 * Thrown when a stop was requested. Distinct from a failure: the runner records
 * the job as 'cancelled', and everything already persisted is deliberately kept.
 */
export class CancelledError extends Error {
  constructor(message = "Stopped") {
    super(message);
  }
}

export interface PipelineContext {
  jobId: number;
  productId: number;
  apiKey: string;
  /** Vision/language model, e.g. gpt-5.6. */
  model: string;
  /** Image generation model, e.g. gpt-image-2. */
  imageModel: string;
  deliveryMode: ImageDeliveryMode;
  uploadsRoot: string;
  signal: AbortSignal;
  /** Throws CancelledError if a stop has been requested. */
  checkCancelled: () => Promise<void>;
  /** Records and broadcasts stage progress. */
  setStage: (stage: JobStage, index?: number, total?: number) => Promise<void>;
  /** Re-reads the product, including images added by earlier stages. */
  reloadProduct: () => Promise<Product>;
  /** Non-fatal notes, surfaced in the job result. */
  note: (message: string) => void;
}

/** A harvested candidate, carried in memory between harvest and normalize. */
export interface Candidate extends DownloadedImage {
  imageUrl: string;
  sourceUrl: string;
  caption: string;
}

/** Accumulated across the run. Each stage reads what earlier stages produced. */
export interface PipelineState {
  research: ResearchResult | null;
  candidates: Candidate[];
  /** How many rows each stage added, for the closing summary. */
  counts: {
    webSourced: number;
    enhanced: number;
    generated: number;
  };
}

export const newState = (): PipelineState => ({
  research: null,
  candidates: [],
  counts: { webSourced: 0, enhanced: 0, generated: 0 },
});

/**
 * How a supplier image is addressed when sent to OpenAI, honouring the Image
 * delivery mode setting: a public URL OpenAI fetches itself, or inline bytes.
 */
export function supplierImageUrl(ctx: PipelineContext, filename: string): string {
  return ctx.deliveryMode === "base64"
    ? imageToDataUrl(ctx.uploadsRoot, ctx.productId, filename)
    : imageToPublicUrl(ctx.productId, filename);
}

/**
 * The base filename for images the pipeline produces for a product: the Hebrew
 * product name, so files are self-describing in the WooCommerce media library
 * rather than being called things like `85_1__gpt.jpg`.
 *
 * reserveFilename appends " (1)", " (2)" and so on, so every image of a product
 * shares one readable stem without ever colliding. Falls back through the English
 * name to a generic stem when a run has not produced a name yet.
 */
export function productBaseName(product: Product): string {
  return product.titleHe.trim() || product.title.trim() || `product-${product.id}`;
}

/** Filename for a generated marketing image: the model's Hebrew SEO name. */
export function generatedBaseName(
  seoNameHe: string,
  kind: ImageKind,
  product: Product
): string {
  return seoNameHe.trim() || `${productBaseName(product)}-${kind}`;
}
