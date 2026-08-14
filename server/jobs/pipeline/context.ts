import { JobStage, ImageKind, Product } from "../../../src/types.js";
import { ImageDeliveryMode } from "../../../db/settings.js";
import {
  ImageInput,
  ResearchResult,
  imageToDataUrl,
  imageToPublicUrl,
  seoSuffixForKind,
} from "../openai.js";
import { readImageFile } from "../images.js";

/**
 * How many image calls one product may have in flight.
 *
 * Multiplies with JOB_CONCURRENCY in runner.ts - three products at four each is
 * twelve concurrent requests, which is comfortably inside a normal image-model
 * rate limit. Lower it if 429s start showing up in the logs despite the retries.
 */
export const IMAGE_CONCURRENCY = Math.max(
  1,
  Number(process.env.IMAGE_CONCURRENCY) || 4
);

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

/** Accumulated across the run. Each stage reads what earlier stages produced. */
export interface PipelineState {
  research: ResearchResult | null;
  /** How many rows each stage added, for the closing summary. */
  counts: {
    enhanced: number;
    generated: number;
  };
}

export const newState = (): PipelineState => ({
  research: null,
  counts: { enhanced: 0, generated: 0 },
});

/**
 * How a supplier image is addressed for the research call, honouring the Image
 * delivery mode setting: a public URL OpenAI fetches itself, or inline bytes.
 *
 * Research only. The image stages upload bytes to /v1/images/edits, which takes
 * file parts and has no URL form - see supplierImageInput.
 */
export function supplierImageUrl(ctx: PipelineContext, filename: string): string {
  return ctx.deliveryMode === "base64"
    ? imageToDataUrl(ctx.uploadsRoot, ctx.productId, filename)
    : imageToPublicUrl(ctx.productId, filename);
}

/** Reads a supplier image off disk as a multipart part for /v1/images/edits. */
export function supplierImageInput(ctx: PipelineContext, filename: string): ImageInput {
  return { bytes: readImageFile(ctx.productId, filename), filename };
}

/**
 * The outcome of one worker slot.
 *
 * A nullable `error` rather than an ok/error discriminated union: this project
 * compiles without `strict`, so narrowing a union on a boolean literal does not
 * work and every read of `.error` would need a cast.
 */
export interface Settled<R> {
  /** What the worker threw, or null if it succeeded. */
  error: any;
  /** Present only when error is null. */
  value?: R;
}

/**
 * Runs `worker` over `items` with at most `limit` in flight, preserving order.
 *
 * The image stages are almost entirely time spent waiting on OpenAI, so running
 * them one at a time made a run take as long as the sum of every call. A cap
 * rather than Promise.all because a product with twenty supplier photos would
 * otherwise open twenty concurrent requests and invite rate limiting - and this
 * runs inside a runner that is already processing several products at once.
 *
 * Never rejects: a worker that throws yields its error in the slot instead, so
 * one failed image cannot abandon the others mid-flight. Callers unpack the
 * results and decide what a failure means. AbortError is the exception - it
 * means the job was stopped, and it propagates.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<Array<Settled<R>>> {
  const results = new Array<Settled<R>>(items.length);
  let next = 0;
  let aborted: any = null;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length || aborted) return;
      try {
        results[index] = { error: null, value: await worker(items[index], index) };
      } catch (err: any) {
        // A stop must halt the whole batch, not just this slot.
        if (err?.name === "AbortError") {
          aborted = err;
          return;
        }
        results[index] = { error: err };
      }
    }
  });

  await Promise.all(runners);
  if (aborted) throw aborted;

  return results;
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

/**
 * Filename for a generated marketing image: an SEO stem describing that specific
 * image, not just the product.
 *
 * Enhanced photos are versions of an upload and take the product name plainly, but
 * a generated image is its own picture with its own subject - the product in a
 * kitchen, the range of colours it comes in - and its filename says which, in
 * Hebrew: `שואב-חלונות-במטבח.jpg`.
 *
 * Hyphenated rather than spaced, because a space becomes %20 in the URL
 * WooCommerce serves and hyphens are what search engines read as word breaks.
 */
export function generatedBaseName(
  kind: ImageKind,
  /** Which repeat of this kind, so the second lifestyle shot is named for its own scene. */
  variant: number,
  product: Product
): string {
  return `${seoSlug(productBaseName(product))}-${seoSuffixForKind(kind, variant)}`;
}

/**
 * Turns a product name into a filename stem: whitespace to hyphens, and out go the
 * characters that have to be percent-encoded in a URL or are simply illegal in a
 * filename.
 *
 * Hebrew letters, Latin letters and digits all pass through untouched - brand names
 * and model codes are part of what makes the name findable, so `שואב חלונות Bosch
 * GlassVAC` becomes `שואב-חלונות-Bosch-GlassVAC`.
 */
export function seoSlug(name: string): string {
  return (
    name
      .trim()
      .replace(/[\\/:*?"<>|#%&{}$!'@+`=]/g, "")
      .replace(/[\s_]+/g, "-")
      // Collapse the runs of hyphens that stripping punctuation can leave behind,
      // then drop any left stranded at either end.
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "") || "product"
  );
}
