import { runResearch } from "./research.js";
import { runHarvest } from "./harvest.js";
import { runNormalize } from "./normalize.js";
import { runEnhance } from "./enhance.js";
import { runGenerate } from "./generate.js";
import { PipelineContext, PipelineState, newState } from "./context.js";

export * from "./context.js";

/**
 * The five stages in order.
 *
 * Ordering is not arbitrary: research names the product and decides which
 * marketing images are worth making, harvest collects the web images before
 * normalize commits them, and generation goes last because it depends on the
 * Hebrew name that research produced.
 */
const STAGES = [runResearch, runHarvest, runNormalize, runEnhance, runGenerate] as const;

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
  const { webSourced, enhanced, generated } = state.counts;
  const name = state.research?.productNameEn || "product";

  const parts = [
    webSourced && `${webSourced} from web`,
    enhanced && `${enhanced} GPT-enhanced`,
    generated && `${generated} generated`,
  ].filter(Boolean);

  return parts.length > 0 ? `${name} - ${parts.join(", ")}` : name;
}
