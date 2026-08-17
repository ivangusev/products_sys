import {
  getJob,
  getActiveJobForProduct,
  insertJob,
  claimJob,
  getQueuedJobIds,
  countRunningJobs,
  finishJob,
  setJobStage,
  requestCancel,
  isCancelRequested,
  cancelIfQueued,
  reapInterruptedJobs,
} from "../../db/jobs.js";
import { getProduct, getProductSummary } from "../../db/products.js";
import {
  getOpenAiKey,
  getOpenAiModel,
  getImageModel,
  getImageDeliveryMode,
} from "../../db/settings.js";
import { OpenAiError } from "./openai.js";
import { ImageError } from "./images.js";
import { runPipeline, CancelledError, PipelineContext } from "./pipeline/index.js";
import { publishJobEvent } from "../events.js";
import { Job, JobStage, JOB_ENRICH_PRODUCT } from "../../src/types.js";

// A run is mostly time spent awaiting OpenAI, so this bounds rate-limit pressure
// rather than CPU. Different products run concurrently up to this cap; a single
// product never has more than one active job.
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

/**
 * Broadcasts a job change.
 *
 * Carries the catalog row, which every connected browser can use, and not the
 * full product: this fires on every stage tick of every concurrent run, and a
 * product's image rows - generation prompts included - are a hundred times the
 * size of the row a sidebar draws. The full detail is loaded lazily by the SSE
 * route, only for a client that has this product open.
 */
async function publish(job: Job) {
  const summary = await getProductSummary(job.productId);
  publishJobEvent(
    {
      jobId: job.id,
      productId: job.productId,
      status: job.status,
      error: job.error,
      summary,
      job,
    },
    () => getProduct(job.productId)
  );
}

export class JobConflictError extends Error {}

/**
 * Queues a run: the whole pipeline, or a single stage of it.
 *
 * One active job per product whichever it is - the stages write to the same
 * product, and two of them running at once would each be working from a product
 * the other is still changing.
 *
 * A single stage is queued rather than done inline in the request because it is
 * the same paid work the full run does, and it should go through the same
 * concurrency cap, stop button and progress events.
 */
export async function enqueueJob(
  productId: number,
  type: string = JOB_ENRICH_PRODUCT
): Promise<Job> {
  const existing = await getActiveJobForProduct(productId);
  if (existing) {
    throw new JobConflictError("A job is already running for this product");
  }

  const job = await insertJob(productId, type);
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

    const ctx: PipelineContext = {
      jobId: job.id,
      productId: job.productId,
      apiKey,
      model: await getOpenAiModel(),
      imageModel: await getImageModel(),
      deliveryMode: await getImageDeliveryMode(),
      uploadsRoot,
      signal: controller.signal,

      checkCancelled: async () => {
        if (await isCancelRequested(job.id)) throw new CancelledError();
      },

      // Each stage change is written and broadcast, so a run that takes minutes
      // reports where it actually is instead of an undifferentiated spinner.
      setStage: async (stage: JobStage, index = 0, total = 0) => {
        const updated = await setJobStage(job.id, stage, index, total);
        if (updated) await publish(updated);
      },

      reloadProduct: async () => {
        const fresh = await getProduct(job.productId);
        if (!fresh) throw new Error("Product was deleted while the job was running");
        return fresh;
      },

      // Replaced by runPipeline with a collector; this is only a safe default.
      note: () => {},
    };

    const outcome = await runPipeline(ctx, job.type);

    // The run can finish just as a stop lands; honour the stop.
    if (await isCancelRequested(job.id)) {
      return void (await settle(job.id, "cancelled", { error: "Stopped" }));
    }

    await settle(job.id, "succeeded", {
      result: outcome.summary,
      // Non-fatal notes ride along in `error` so the UI can show why a stage
      // produced nothing - "no web images found" is worth seeing on a success.
      error: outcome.notes.length > 0 ? outcome.notes.join(" · ") : null,
    });
  } catch (err: any) {
    if (err?.name === "AbortError" || err instanceof CancelledError) {
      // Everything completed before the stop stays persisted - stages commit as
      // they go precisely so a stop does not throw away paid-for work.
      await settle(job.id, "cancelled", { error: "Stopped" });
      return;
    }
    const message =
      err instanceof OpenAiError || err instanceof ImageError
        ? err.message
        : `Unexpected error: ${err?.message ?? err}`;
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
