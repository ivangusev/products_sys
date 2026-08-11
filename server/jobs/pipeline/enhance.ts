import { enhanceImage } from "../openai.js";
import { normalizeToSquare, removeImageFile } from "../images.js";
import { addImage } from "../../../db/products.js";
import {
  PipelineContext,
  PipelineState,
  productBaseName,
  supplierImageUrl,
} from "./context.js";

// Stage 4 - improve the quality of the supplier photos and square them.
//
// This is the only derived version a supplier photo gets: gpt-image-2 sharpens
// and cleans up the picture without restyling it, then it goes through the same
// sharp squaring step as everything else so the gallery is dimensionally
// consistent.

export async function runEnhance(
  ctx: PipelineContext,
  state: PipelineState
): Promise<void> {
  const product = await ctx.reloadProduct();

  const alreadyEnhanced = new Set(
    product.images
      .filter((img) => img.source === "gpt_enhanced" && img.derivedFromId !== null)
      .map((img) => img.derivedFromId as number)
  );

  // Every supplier photo is enhanced - there is no cap. A re-run only picks up
  // the ones that do not have an enhanced version yet.
  const pending = product.images.filter(
    (img) => img.source === "raw_supplier" && !alreadyEnhanced.has(img.id)
  );

  if (pending.length === 0) return;

  await ctx.setStage("enhance", 0, pending.length);

  const baseName = productBaseName(product);

  for (const [index, image] of pending.entries()) {
    await ctx.checkCancelled();
    await ctx.setStage("enhance", index + 1, pending.length);

    let filename: string | null = null;
    try {
      const { bytes, prompt } = await enhanceImage({
        apiKey: ctx.apiKey,
        model: ctx.model,
        imageModel: ctx.imageModel,
        imageDataUrl: supplierImageUrl(ctx, image.filename),
        signal: ctx.signal,
      });

      const result = await normalizeToSquare(bytes, ctx.productId, baseName);
      filename = result.filename;

      await addImage(ctx.productId, result.filename, {
        source: "gpt_enhanced",
        // A clean shot of the item itself, which is what a listing's main image is.
        tags: ["main product"],
        derivedFromId: image.id,
        altHe: product.titleHe || null,
        width: result.width,
        height: result.height,
        promptUsed: prompt,
      });
      state.counts.enhanced += 1;
    } catch (err: any) {
      if (err?.name === "AbortError") throw err;
      if (filename) await removeImageFile(ctx.productId, filename);
      // Content policy refusals and transient errors are per-image; keep going.
      ctx.note(`Could not enhance ${image.filename}: ${err.message}`);
    }
  }
}
