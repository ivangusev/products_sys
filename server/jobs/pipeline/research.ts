import { researchProduct } from "../openai.js";
import { setProductNames, addProductTokens } from "../../../db/products.js";
import { PipelineContext, PipelineState, supplierImageUrl } from "./context.js";

// Stage 1 - identify the product and locate it online.

export async function runResearch(
  ctx: PipelineContext,
  state: PipelineState
): Promise<void> {
  await ctx.setStage("research");

  const product = await ctx.reloadProduct();
  const supplierImages = product.images.filter((img) => img.source === "raw_supplier");

  // Every supplier photo, not a sample of them. Identification is only as good as
  // what is legible somewhere in the set - the model number is often readable on
  // just one shot of the base or the box, and that shot is as likely to be the
  // eighth upload as the first. This is one request regardless of image count, so
  // the extra images cost input tokens rather than extra calls.
  const imageUrls = supplierImages.map((img) => supplierImageUrl(ctx, img.filename));

  const research = await researchProduct({
    apiKey: ctx.apiKey,
    model: ctx.model,
    imageUrls,
    signal: ctx.signal,
  });

  state.research = research;

  // Recorded before the names are: research is a paid call whether or not it
  // produced anything usable, and the total should say so.
  await addProductTokens(ctx.productId, research.usage.tokens);

  // Persisted immediately, before any image work is attempted. The names are the
  // single most valuable thing the run produces, and they should survive a
  // failure or a stop in any later stage.
  await setProductNames(ctx.productId, research.productNameEn, research.productNameHe, {
    brand: research.brand,
    modelCode: research.modelCode,
    confidence: research.confidence,
    searchQueryUsed: research.searchQueryUsed,
    sourceUrls: research.sourceUrls,
    // Kept because the generated colour grid numbers its cells in this order,
    // so this list is the only record of which colour "3" on that image is.
    colorVariants: research.colorVariants,
    // The two the image stages actually draw from. Stored so a later run that
    // only makes one image - the banner - can reuse what this call already
    // learned instead of paying for the same answers again.
    appearance: research.appearance,
    bestImageIndex: research.bestImageIndex,
  });

  if (!research.productNameHe) {
    ctx.note("The model returned no Hebrew name");
  }
}

/**
 * The research a later, narrower run needs - from the product row if an earlier
 * run stored it, and only otherwise from a fresh call.
 *
 * Research is the one paid stage that produces no image, and its answers do not
 * go stale: the product in the photos is the same product it was. Re-running it
 * to make a single banner would double what that banner costs and rewrite the
 * names for good measure.
 *
 * Rows written before appearance and bestImageIndex were stored simply fall back
 * - an empty appearance is a prompt with less detail in it, and index 0 is the
 * first supplier photo, which is what the whole pipeline used before research
 * started choosing.
 */
export async function runResearchIfMissing(
  ctx: PipelineContext,
  state: PipelineState
): Promise<void> {
  const product = await ctx.reloadProduct();
  const stored = product.research;

  if (!stored || !product.titleHe.trim()) return runResearch(ctx, state);

  state.research = {
    productNameEn: product.title,
    productNameHe: product.titleHe,
    brand: stored.brand,
    modelCode: stored.modelCode,
    confidence: stored.confidence,
    searchQueryUsed: stored.searchQueryUsed,
    sourceUrls: stored.sourceUrls,
    appearance: stored.appearance ?? "",
    bestImageIndex: stored.bestImageIndex ?? 0,
    colorVariants: stored.colorVariants ?? [],
    // Nothing was spent getting this back out of the database.
    usage: { tokens: 0, durationMs: 0 },
  };
}
