import { runResearch, runResearchIfMissing } from "./research.js";
import { runEnhance } from "./enhance.js";
import { runGenerate, runGenerateNasBanner } from "./generate.js";
import { CancelledError, PipelineContext, PipelineState, newState } from "./context.js";
import {
  JOB_RESEARCH,
  JOB_ENHANCE,
  JOB_GENERATE,
  JOB_NAS_BANNER,
} from "../../../src/types.js";

export * from "./context.js";

type Stage = (ctx: PipelineContext, state: PipelineState) => Promise<void>;

/** A stop, from either side of a phase, as opposed to a genuine failure. */
const isStop = (err: any): boolean =>
  err?.name === "AbortError" || err instanceof CancelledError;

/**
 * Research and enhancement at the same time.
 *
 * They were sequential because enhancement takes the product's Hebrew name for
 * its filenames and its alt text, so it looked like it needed research first.
 * It does not: it needs the name to *save* a photo, not to draw one, and
 * drawing is where a run spends its minutes. So research goes out with the
 * first redraws, and each finished photo waits for the name just before it is
 * written - a wait that has almost always already elapsed, research being one
 * call against enhancement's one per supplier photo.
 *
 * Both are allowed to finish before either failure is raised. Abandoning the
 * redraws the moment research came back badly would leave images being written
 * for a job the runner had already settled.
 *
 * Only research reports the stage, once, at the start; enhancement then owns
 * the counter, so the progress line reads as one thing at a time rather than
 * two writers fighting over it. The tracker lights the research node from the
 * absence of stored answers instead.
 */
async function runResearchWithEnhance(
  ctx: PipelineContext,
  state: PipelineState
): Promise<void> {
  const research = runResearch(ctx, state);

  // Never rejects: enhancement waits on this for names, and research failing
  // must not throw away photographs that were already drawn and paid for.
  state.researchReady = research.catch(() => {});

  const settled = await Promise.allSettled([research, runEnhance(ctx, state)]);
  const failures = settled
    .filter((outcome) => outcome.status === "rejected")
    .map((outcome: any) => outcome.reason);

  if (failures.length === 0) return;

  // A stop reported by one side is why the other stopped too, so it is the
  // reason worth keeping - the runner records a stop as 'cancelled' and a
  // failure as 'failed', and a stop must not surface as a crash.
  throw failures.find(isStop) ?? failures[0];
}

/**
 * The full run: research alongside enhancement, then generation.
 *
 * Generation stays behind both, and unlike enhancement it genuinely cannot move
 * up - it draws the product from the written appearance research produces and
 * captions it in the Hebrew name, so with neither in hand there is nothing for
 * it to make.
 *
 * There were five stages. Harvesting images from web search and committing them
 * ran between research and enhancement; both are gone, because what search
 * returned was whatever matched the query rather than confirmed photographs of
 * this exact product, and a gallery of near-misses is worse than no gallery.
 */
const STAGES = [runResearchWithEnhance, runGenerate] as const;

/**
 * The same stages, runnable one at a time - a step of the tracker each.
 *
 * Each entry is what its button does and nothing else, so enhancing does not
 * generate and generating does not re-enhance. The two that need to know what the
 * product is start with runResearchIfMissing rather than runResearch: research is
 * a paid call that produces no image and whose answers do not go stale, so it is
 * repeated only when the product has none stored. Enhancement is not one of them:
 * it redraws a photograph that is already in front of it, and takes the name the
 * product happens to have when its own button is what started the run.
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
