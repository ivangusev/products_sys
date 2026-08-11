import { normalizeToSquare, removeImageFile } from "../images.js";
import { addImage } from "../../../db/products.js";
import { PipelineContext, PipelineState, productBaseName } from "./context.js";

// Stage 3 - commit the harvested web images, squared and sharpened.
//
// Supplier photos are deliberately NOT copied here. They get exactly one derived
// version, produced by the GPT enhancement stage, which squares them through this
// same code path - a second faithful-but-resized copy of every upload was just
// noise in the gallery.

export async function runNormalize(
  ctx: PipelineContext,
  state: PipelineState
): Promise<void> {
  if (state.candidates.length === 0) return;

  await ctx.setStage("normalize", 0, state.candidates.length);

  const product = await ctx.reloadProduct();
  const baseName = productBaseName(product);

  for (const [index, candidate] of state.candidates.entries()) {
    await ctx.checkCancelled();
    await ctx.setStage("normalize", index + 1, state.candidates.length);

    let filename: string | null = null;
    try {
      const result = await normalizeToSquare(candidate.bytes, ctx.productId, baseName);
      filename = result.filename;

      await addImage(ctx.productId, result.filename, {
        source: "web_sourced",
        // Tagged for what it actually is: something web search returned for the
        // product query, not an image confirmed to be this exact model.
        tags: ["web search"],
        originUrl: candidate.sourceUrl || candidate.imageUrl,
        altHe: product.titleHe || null,
        width: result.width,
        height: result.height,
      });
      state.counts.webSourced += 1;
    } catch (err: any) {
      // The file is written before the row; if the insert fails, do not leave an
      // orphaned file sitting in the product folder.
      if (filename) await removeImageFile(ctx.productId, filename);
      ctx.note(`Could not store a web image: ${err.message}`);
    }
  }
}
