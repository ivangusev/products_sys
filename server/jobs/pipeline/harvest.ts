import { downloadImage, contentHash, isDuplicate, readImageFile } from "../images.js";
import { PipelineContext, PipelineState, Candidate } from "./context.js";

// Stage 2 - download the images web search turned up.
//
// Nothing is written to product_images here; the next stage squares them and
// commits them. Every image search returns is kept - there is no same-product
// check, so these are what the search found for the query, not images confirmed
// to be this exact model. They carry the "web search" tag for that reason.

/** Enough for a good gallery; beyond this the extra images are near-duplicates. */
const MAX_CANDIDATES = 8;

export async function runHarvest(
  ctx: PipelineContext,
  state: PipelineState
): Promise<void> {
  await ctx.setStage("harvest");

  const research = state.research;
  if (!research) return;

  const urls = research.candidateImages.slice(0, MAX_CANDIDATES * 2);
  if (urls.length === 0) {
    ctx.note("Web search returned no images for this product");
    return;
  }

  // Seed the dedupe set with what the product already has, so a re-run does not
  // collect the same picture twice and a harvested image cannot duplicate a
  // supplier photo.
  const seen: string[] = [];
  const product = await ctx.reloadProduct();
  for (const img of product.images) {
    try {
      seen.push(await contentHash(readImageFile(ctx.productId, img.filename)));
    } catch {
      /* unreadable file - it just will not participate in dedupe */
    }
  }

  for (const [index, candidate] of urls.entries()) {
    if (state.candidates.length >= MAX_CANDIDATES) break;
    await ctx.checkCancelled();
    await ctx.setStage("harvest", index + 1, urls.length);

    const downloaded = await downloadImage(candidate.imageUrl, ctx.signal);
    if (!downloaded) continue; // dead link, too small, not an image - all normal

    // Near-match, not exact: the same hero shot served by two retailers differs
    // by a few bits after their respective re-encodes.
    if (isDuplicate(downloaded.hash, seen)) continue;
    seen.push(downloaded.hash);

    state.candidates.push({
      ...downloaded,
      imageUrl: candidate.imageUrl,
      sourceUrl: candidate.sourceUrl,
      caption: candidate.caption,
    } satisfies Candidate);
  }

  if (state.candidates.length === 0) {
    ctx.note("No usable images could be downloaded from the search results");
  }
}
