import { EventEmitter } from "events";
import { JobEvent } from "../../src/types.js";

// In-process fan-out for job status changes. The SSE route subscribes here.
//
// Single process today, so an EventEmitter is enough. If the runner ever moves
// out of process this becomes the one place that needs a real pub/sub.

class JobEvents extends EventEmitter {
  emitChange(event: JobEvent) {
    this.emit("change", event);
  }

  onChange(listener: (event: JobEvent) => void) {
    this.on("change", listener);
    return () => this.off("change", listener);
  }
}

export const jobEvents = new JobEvents();

// Each SSE client adds a listener; the default cap of 10 would warn on the 11th.
jobEvents.setMaxListeners(0);
