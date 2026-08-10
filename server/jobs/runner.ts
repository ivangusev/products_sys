import {
  getJob,
  getActiveJobForProduct,
  insertJob,
  claimJob,
  getQueuedJobIds,
  countRunningJobs,
  finishJob,
  requestCancel,
  isCancelRequested,
  cancelIfQueued,
  reapInterruptedJobs,
} from "../../db/jobs.js";
import { getProduct, setProductTitle } from "../../db/products.js";
import { getOpenAiKey, getOpenAiModel, getImageDeliveryMode } from "../../db/settings.js";
import {
  identifyProductFromImage,
  imageToDataUrl,
  imageToPublicUrl,
  OpenAiError,
} from "./openai.js";
import { jobEvents } from "./events.js";
import { Job } from "../../src/types.js";

export const JOB_IDENTIFY_PRODUCT = "identify_product";

// The work is a single HTTPS request, so this bounds OpenAI rate-limit pressure,
// not CPU. Different products run concurrently up to this cap; a single product
// never has more than one active job.
const CONCURRENCY = Math.max(1, Number(process.env.JOB_CONCURRENCY) || 3);

// Cancellation needs to interrupt an in-flight fetch, which only in-memory state
// can do. The DB flag remains the source of truth so stop still works if the
// runner ever moves out of process.
const inFlight = new Map<number, AbortController>();

let uploadsRoot = "";
let pumping = false;

export function configureRunner(opts: { uploadsRoot: string }) {
  uploadsRoot = opts.uploadsRoot;
}

async function publish(job: Job) {
  const product = await getProduct(job.productId);
  jobEvents.emitChange({
    jobId: job.id,
    productId: job.productId,
    status: job.status,
    error: job.error,
    productTitle: product?.title ?? "",
    job,
  });
}

export class JobConflictError extends Error {}

/** Queues an identification job. One active job per product. */
export async function enqueueIdentifyJob(productId: number): Promise<Job> {
  const existing = await getActiveJobForProduct(productId);
  if (existing) {
    throw new JobConflictError("A job is already running for this product");
  }

  const job = await insertJob(productId, JOB_IDENTIFY_PRODUCT);
  await publish(job);
  void pump();
  return job;
}

export async function stopJob(jobId: number): Promise<Job | null> {
  // Still queued: it never started, so cancel outright.
  const cancelled = await cancelIfQueued(jobId);
  if (cancelled) {
    await publish(cancelled);
    void pump();
    return cancelled;
  }

  const job = await getJob(jobId);
  if (!job) return null;
  if (job.status !== "running") return job; // already finished - nothing to stop

  await requestCancel(jobId);
  inFlight.get(jobId)?.abort();
  return getJob(jobId);
}

/** Claims and runs queued work until the concurrency cap is reached. */
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;

  try {
    for (;;) {
      const free = CONCURRENCY - (await countRunningJobs());
      if (free <= 0) return;

      const ids = await getQueuedJobIds(free);
      if (ids.length === 0) return;

      let started = 0;
      for (const id of ids) {
        const job = await claimJob(id);
        if (!job) continue; // claimed elsewhere

        started += 1;
        // Deliberately not awaited: jobs run concurrently, and pump() must stay
        // responsive. Completion re-enters pump() to drain the rest of the queue.
        void execute(job)
          .catch((err) => console.error(`Job ${job.id} crashed:`, err))
          .finally(() => {
            inFlight.delete(job.id);
            void pump();
          });
      }

      if (started === 0) return;
    }
  } finally {
    pumping = false;
  }
}

async function execute(job: Job): Promise<void> {
  await publish(job); // -> running

  const controller = new AbortController();
  inFlight.set(job.id, controller);

  try {
    if (await isCancelRequested(job.id)) {
      return void (await settle(job.id, "cancelled", { error: "Stopped before it started" }));
    }

    const product = await getProduct(job.productId);
    if (!product) {
      return void (await settle(job.id, "failed", { error: "Product no longer exists" }));
    }
    if (product.images.length === 0) {
      return void (await settle(job.id, "failed", {
        error: "This product has no images to identify",
      }));
    }

    const apiKey = await getOpenAiKey();
    if (!apiKey) {
      return void (await settle(job.id, "failed", {
        error: "No OpenAI API key configured. Add one in System Settings.",
      }));
    }

    // For now only the first image is sent. images are already ordered oldest
    // first by getProduct, so this is the first file the user uploaded.
    const firstImage = product.images[0];
    const mode = await getImageDeliveryMode();
    const imageUrl =
      mode === "base64"
        ? imageToDataUrl(uploadsRoot, product.id, firstImage.filename)
        : imageToPublicUrl(product.id, firstImage.filename);

    const productName = await identifyProductFromImage({
      apiKey,
      model: await getOpenAiModel(),
      imageUrl,
      signal: controller.signal,
    });

    // The request can finish just as a stop lands; honour the stop.
    if (await isCancelRequested(job.id)) {
      return void (await settle(job.id, "cancelled", { error: "Stopped" }));
    }

    await setProductTitle(product.id, productName);
    await settle(job.id, "succeeded", { result: productName });
  } catch (err: any) {
    if (err?.name === "AbortError") {
      await settle(job.id, "cancelled", { error: "Stopped" });
      return;
    }
    const message =
      err instanceof OpenAiError ? err.message : `Unexpected error: ${err?.message ?? err}`;
    await settle(job.id, "failed", { error: message });
  }
}

async function settle(
  jobId: number,
  status: "succeeded" | "failed" | "cancelled",
  opts: { result?: string | null; error?: string | null }
): Promise<void> {
  const job = await finishJob(jobId, status, opts);
  if (job) await publish(job);
}

/**
 * Called once at startup. Anything left marked running died with the previous
 * process; queued rows survive and get picked up here.
 */
export async function initRunner(): Promise<void> {
  const reaped = await reapInterruptedJobs();
  if (reaped > 0) {
    console.log(`Marked ${reaped} interrupted job(s) as failed after restart.`);
  }
  void pump();
}
