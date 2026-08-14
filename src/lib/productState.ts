import { Product, ProductSummary, Job } from '../types';

// How the browser folds an update into the product state it already holds.
//
// Updates arrive from two independent directions - REST responses to things the
// user did, and job events pushed over SSE - and there is no ordering between
// them. Both carry a whole product, so whichever is applied last wins unless
// something decides which one is actually newer. That decision lives here,
// separately from App.tsx, because it is the part with real rules.

/**
 * Derives a catalog-list row from a full product, so a direct mutation (an
 * upload, an edit, a job event) can patch the sidebar without re-fetching the
 * whole list. Mirrors the cover-image pick db/products.ts does in SQL.
 */
export const summarizeProduct = (p: Product): ProductSummary => {
  const cover = p.images.find((img) => img.inFinalSet) || p.images[0] || null;
  return {
    id: p.id,
    title: p.title,
    titleHe: p.titleHe,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    job: p.job,
    // Narrowed to the same fields the server sends, so a row derived here and a
    // row that came off the catalog query are interchangeable.
    coverImage: cover
      ? {
          id: cover.id,
          url: cover.url,
          thumbUrl: cover.thumbUrl,
          isVideo: cover.isVideo,
        }
      : null,
    imageCount: p.images.length,
    finalSetCount: p.images.filter((img) => img.inFinalSet).length,
  };
};

/**
 * Which of two views of the same product's job is the more recent.
 *
 * Compared by id first, not just by timestamp: a re-run is a different row with
 * a higher id, and it supersedes the previous job however the clocks compare.
 */
export const isNewerJob = (
  prev: Job | null | undefined,
  next: Job | null | undefined
): boolean => {
  if (!next) return false;
  if (!prev) return true;
  if (next.id !== prev.id) return next.id > prev.id;
  return next.updatedAt >= prev.updatedAt;
};

/**
 * Folds an incoming product + job into what is already on screen, keeping
 * whichever of each is newer.
 *
 * The two halves are compared separately because they move independently: a
 * stage change bumps jobs.updated_at but touches nothing on the product, so an
 * event carrying a genuinely newer job routinely carries a product body that is
 * merely equal - and an event that lost a race to a PATCH response carries an
 * older body with a newer job. Taking the whole payload either way is what makes
 * a final-set toggle silently revert a moment after the user clicks it.
 *
 * Returns `prev` unchanged when neither half moved, so a memoized sidebar row
 * whose product had no real change does not re-render.
 */
export const mergeProduct = (
  prev: Product,
  incoming: Product | null | undefined,
  job: Job | null | undefined
): Product => {
  // ISO-8601 in UTC throughout (db/products.ts normalises), so string order is
  // chronological order.
  const base = incoming && incoming.updatedAt >= prev.updatedAt ? incoming : prev;
  const prevJob = prev.job ?? null;
  const nextJob = isNewerJob(prevJob, job) ? job! : prevJob;
  if (base === prev && nextJob === prevJob) return prev;
  return { ...base, job: nextJob };
};

/**
 * mergeProduct, for a catalog row. Takes a summary rather than a product,
 * because that is all a job event now carries for products other than the one
 * the browser has open.
 */
export const mergeSummary = (
  prev: ProductSummary,
  incoming: ProductSummary | null | undefined,
  job: Job | null | undefined
): ProductSummary => {
  const fresher = !!incoming && incoming.updatedAt >= prev.updatedAt;
  const prevJob = prev.job ?? null;
  const nextJob = isNewerJob(prevJob, job) ? job! : prevJob;
  if (!fresher && nextJob === prevJob) return prev;
  return { ...(fresher ? incoming! : prev), job: nextJob };
};

/** Places a row in the same order the server lists them: newest first. */
export const insertSummary = (
  list: ProductSummary[],
  summary: ProductSummary
): ProductSummary[] => {
  const index = list.findIndex(
    (p) =>
      p.createdAt < summary.createdAt ||
      (p.createdAt === summary.createdAt && p.id < summary.id)
  );
  if (index === -1) return [...list, summary];
  return [...list.slice(0, index), summary, ...list.slice(index)];
};

/** Replaces a row if the catalog already has it, inserts it in order if not. */
export const upsertSummary = (
  list: ProductSummary[],
  summary: ProductSummary
): ProductSummary[] => {
  const index = list.findIndex((p) => p.id === summary.id);
  if (index === -1) return insertSummary(list, summary);
  const copy = list.slice();
  copy[index] = summary;
  return copy;
};
