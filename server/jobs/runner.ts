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
  beginDelivery,
  recordDeliveryAccepted,
  recordDeliveryProgress,
  failDelivery,
} from "../../db/deliveries.js";
import {
  getOpenAiKey,
  getOpenAiModel,
  getImageModel,
  getImageDeliveryMode,
} from "../../db/settings.js";
import { getSiteAuth } from "../../db/wpSites.js";
import { OpenAiError } from "./openai.js";
import { ImageError } from "./images.js";
import {
  DeliveryError,
  buildPayload,
  createRemoteProduct,
  droppedImageCount,
  externalIdFor,
  pollUntilFinished,
  usingPlaceholderMedia,
} from "./delivery.js";
import { runPipeline, CancelledError, PipelineContext } from "./pipeline/index.js";
import { publishJobEvent } from "../events.js";
import { Job, JobStage, JOB_ENRICH_PRODUCT, JOB_DELIVER } from "../../src/types.js";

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
  type: string = JOB_ENRICH_PRODUCT,
  /** The destination store, for a delivery. Ignored by every other job type. */
  siteId: number | null = null
): Promise<Job> {
  const existing = await getActiveJobForProduct(productId);
  if (existing) {
    throw new JobConflictError("A job is already running for this product");
  }

  const job = await insertJob(productId, type, type === JOB_DELIVER ? siteId : null);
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

    // Delivery shares the queue, the stop button and the restart reaping, but
    // none of the pipeline below it: it spends no tokens and needs no model, so
    // it branches before the OpenAI key is even looked up.
    if (job.type === JOB_DELIVER) {
      return void (await executeDelivery(job, controller.signal));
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
      err instanceof OpenAiError || err instanceof ImageError || err instanceof DeliveryError
        ? err.message
        : `Unexpected error: ${err?.message ?? err}`;
    await settle(job.id, "failed", { error: message });
  }
}

/**
 * Publishes a product to the store and follows it to completion.
 *
 * Two halves with different failure meanings, which is why the delivery row is
 * written separately from the job row: the job says whether this process did its
 * work, while the row says what the store made of it. A delivery can finish
 * 'done' with images the store could not download, and that is a success worth
 * qualifying rather than a failure.
 *
 * Nothing here is destructive on the store's side - it creates the product as a
 * draft and leaves it that way for a human to review - and re-posting the same
 * external_id returns the original job rather than a second listing, so a retry
 * after a timeout is safe.
 */
async function executeDelivery(job: Job, signal: AbortSignal): Promise<void> {
  const productId = job.productId;

  // Written before anything is attempted, so a failure in the very first step
  // still leaves the workspace something to show. The store goes in with it:
  // there is one delivery row per product, and it has to say where this attempt
  // is going even if the attempt never gets off the ground.
  await beginDelivery(productId, externalIdFor(productId), job.siteId);
  await publishProduct(job);

  try {
    if (job.siteId == null) {
      throw new DeliveryError(
        "No store was chosen for this delivery. Add one under System Settings > " +
          "WooCommerce, then deliver again.",
        "no_site"
      );
    }

    const auth = await getSiteAuth(job.siteId);
    if (!auth) {
      throw new DeliveryError(
        "That store is not fully configured. Check its site URL, username and " +
          "application password under System Settings > WooCommerce.",
        "not_configured"
      );
    }

    const product = await getProduct(productId);
    if (!product) throw new DeliveryError("Product no longer exists", "no_product");

    const payload = buildPayload(product, { includeAcf: auth.sendAcf });

    // Loud on purpose. The delivery is real and the store will accept it, but
    // the pictures in it are not this product's, and that must not be something
    // anyone discovers later by looking at the listing.
    if (usingPlaceholderMedia()) {
      console.warn(
        `Product ${productId}: APP_URL is not set, so placeholder media was sent ` +
          "instead of this product's own images."
      );
    }

    const created = await createRemoteProduct(auth, payload, signal);
    await recordDeliveryAccepted(productId, {
      remoteJobId: created.jobId,
      remoteProductId: created.productId,
      status: created.status,
    });
    await publishProduct(job);

    const final = await pollUntilFinished(auth, created.jobId, {
      signal,
      checkCancelled: async () => {
        if (await isCancelRequested(job.id)) throw new CancelledError();
      },
      onProgress: async (state) => {
        await recordDeliveryProgress(productId, state);
        await publishProduct(job);
      },
    });

    // The last poll is recorded again: onProgress only fires on a status change,
    // and the terminal poll carries the edit URL and media counts that the
    // status change alone did not.
    await recordDeliveryProgress(productId, final);

    if (final.status === "failed") {
      return void (await settle(job.id, "failed", {
        error: final.errorMessage || `The store reported ${final.errorCode || "a failure"}`,
      }));
    }

    const notes = [
      !auth.sendAcf &&
        "custom fields are turned off for this store, so the banner and video were not sent",
      usingPlaceholderMedia() &&
        "APP_URL is not set, so placeholder test media was sent instead of this product's images",
      created.alreadyExisted && "the store already had this product, so its original job was reused",
      final.mediaFailed.length > 0 && `${final.mediaFailed.length} image(s) could not be downloaded`,
      droppedImageCount(product) > 0 &&
        `${droppedImageCount(product)} image(s) beyond the store's limit of 20 were not sent`,
    ].filter(Boolean) as string[];

    await settle(job.id, "succeeded", {
      result: `Delivered to ${auth.name} as draft${final.productId ? ` #${final.productId}` : ""}`,
      error: notes.length > 0 ? notes.join(" · ") : null,
    });
  } catch (err: any) {
    const stopped = err?.name === "AbortError" || err instanceof CancelledError;
    const message = stopped
      ? "Stopped. The store may still finish a delivery it already accepted."
      : err instanceof DeliveryError
        ? err.message
        : `Unexpected error: ${err?.message ?? err}`;

    await failDelivery(productId, message, stopped ? "stopped" : err?.code ?? "local_error");
    await settle(job.id, stopped ? "cancelled" : "failed", { error: message });
  } finally {
    await publishProduct(job);
  }
}

/**
 * Broadcasts that the product changed while the job itself did not.
 *
 * Delivery progress lives on the product, not on the job row, so the ordinary
 * stage-change publish has nothing to report - but the workspace still needs to
 * see the store's status move.
 */
async function publishProduct(job: Job): Promise<void> {
  const fresh = await getJob(job.id);
  if (fresh) await publish(fresh);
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
