import { runResearch, runResearchIfMissing } from "./research.js";
import { runEnhance } from "./enhance.js";
import { runGenerate, runGenerateNasBanner } from "./generate.js";
import { PipelineContext, PipelineState, newState } from "./context.js";
import {
  JOB_RESEARCH,
  JOB_ENHANCE,
  JOB_GENERATE,
  JOB_NAS_BANNER,
} from "../../../src/types.js";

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

type Stage = (ctx: PipelineContext, state: PipelineState) => Promise<void>;

/**
 * The same stages, runnable one at a time - a step of the tracker each.
 *
 * Each entry is what its button does and nothing else, so enhancing does not
 * generate and generating does not re-enhance. The two that need to know what the
 * product is start with runResearchIfMissing rather than runResearch: research is
 * a paid call that produces no image and whose answers do not go stale, so it is
 * repeated only when the product has none stored. Enhancement needs no research
 * at all - it redraws a photograph that is already in front of it.
 *
 * The banner run also reports stage 'generate', which is why the tracker decides
 * which step is live from the job's type rather than from its stage.
 */
const PIPELINES: Record<string, readonly Stage[]> = {
  [JOB_RESEARCH]: [runResearch],
  [JOB_ENHANCE]: [runEnhance],
  [JOB_GENERATE]: [runResearchIfMissing, runGenerate],
  [JOB_NAS_BANNER]: [runResearchIfMissing, runGenerateNasBanner],
};

export interface PipelineOutcome {
  /** One-line summary of what the run produced, stored as the job result. */
  summary: string;
  notes: string[];
  state: PipelineState;
}

/**
 * Runs what the job asked for: one stage, or the whole pipeline.
 *
 * Every stage persists its own output before the next one starts, so a stop or a
 * failure part way through keeps everything already produced - which matters when
 * the paid stages are at the end and the run takes minutes. An unrecognised type
 * runs everything, which is what the pre-pipeline 'identify_product' rows mean.
 */
export async function runPipeline(
  ctx: PipelineContext,
  jobType: string
): Promise<PipelineOutcome> {
  return runStages(ctx, PIPELINES[jobType] ?? STAGES);
}

async function runStages(
  ctx: PipelineContext,
  stages: readonly Stage[]
): Promise<PipelineOutcome> {
  const state = newState();
  const notes: string[] = [];

  const contextWithNotes: PipelineContext = {
    ...ctx,
    note: (message: string) => notes.push(message),
  };

  for (const stage of stages) {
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
