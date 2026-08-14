import { runResearch } from "./research.js";
import { runEnhance } from "./enhance.js";
import { runGenerate } from "./generate.js";
import { PipelineContext, PipelineState, newState } from "./context.js";

export * from "./context.js";

/**
 * The three stages in order.
 *
 * Ordering is not arbitrary: research identifies the product and names it, and
 * both image stages depend on what it produced - enhancement needs the name for
 * its filenames, generation needs the Hebrew name for its copy and the written
 * appearance to draw from.
 *
 * There were five. Harvesting images from web search and committing them ran
 * between research and enhancement; both are gone, because what search returned
 * was whatever matched the query rather than confirmed photographs of this exact
 * product, and a gallery of near-misses is worse than no gallery.
 */
const STAGES = [runResearch, runEnhance, runGenerate] as const;

export interface PipelineOutcome {
  /** One-line summary of what the run produced, stored as the job result. */
  summary: string;
  notes: string[];
  state: PipelineState;
}

/**
 * Runs a full enrichment.
 *
 * Every stage persists its own output before the next one starts, so a stop or a
 * failure part way through keeps everything already produced - which matters when
 * the paid stages are at the end and the run takes minutes.
 */
export async function runPipeline(ctx: PipelineContext): Promise<PipelineOutcome> {
  const state = newState();
  const notes: string[] = [];

  const contextWithNotes: PipelineContext = {
    ...ctx,
    note: (message: string) => notes.push(message),
  };

  for (const stage of STAGES) {
    await contextWithNotes.checkCancelled();
    await stage(contextWithNotes, state);
  }

  return { summary: summarize(state), notes, state };
}

export function summarize(state: PipelineState): string {
  const { enhanced, generated } = state.counts;
  const name = state.research?.productNameEn || "product";

  const parts = [
    enhanced && `${enhanced} GPT-enhanced`,
    generated && `${generated} generated`,
  ].filter(Boolean);

  return parts.length > 0 ? `${name} - ${parts.join(", ")}` : name;
}
