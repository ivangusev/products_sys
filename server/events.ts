import { EventEmitter } from "events";
import { JobEvent, Product } from "../src/types.js";

// In-process fan-out for everything the browser needs to hear about. The SSE
// route subscribes here.
//
// Single process today, so an EventEmitter is enough. If the runner ever moves
// out of process this becomes the one place that needs a real pub/sub.
//
// This started as job events only, and moved up out of jobs/ when product
// deletion joined them. One emitter rather than one per subject, because the
// order between them matters: a product's deletion must not overtake the job
// events that preceded it, and separate channels could not promise that.

export type StreamEvent =
  | {
      type: "job";
      /** Carries the catalog row, which is what every client can use. */
      event: JobEvent;
      /**
       * Loads the product's full detail, for the one client that has it open.
       *
       * A function rather than a field, and memoized by publishJobEvent, so
       * that the image rows are read once if somebody is watching and not at
       * all if nobody is - which, during a run with the browser on a different
       * product or closed entirely, is every event.
       */
      loadFull: () => Promise<Product | null>;
    }
  /** A product row is gone. Sent for an explicit delete; a product deleted
   *  while a job was running for it is already implied by that job's event
   *  carrying a null summary. */
  | { type: "product_deleted"; productId: number };

class StreamEvents extends EventEmitter {
  emitEvent(event: StreamEvent) {
    this.emit("event", event);
  }

  onEvent(listener: (event: StreamEvent) => void) {
    this.on("event", listener);
    return () => this.off("event", listener);
  }
}

export const streamEvents = new StreamEvents();

// Each SSE client adds a listener; the default cap of 10 would warn on the 11th.
streamEvents.setMaxListeners(0);

/** Callers publish through these rather than building envelopes by hand. */
export const publishJobEvent = (
  event: JobEvent,
  loadFull: () => Promise<Product | null>
) => {
  // Memoized across subscribers: two browsers watching the same product cost
  // one read between them, not one each.
  let cached: Promise<Product | null> | undefined;
  streamEvents.emitEvent({
    type: "job",
    event,
    loadFull: () => (cached ??= loadFull()),
  });
};

export const publishProductDeleted = (productId: number) =>
  streamEvents.emitEvent({ type: "product_deleted", productId });
