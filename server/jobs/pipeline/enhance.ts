import { enhanceImage } from "../openai.js";
import { normalizeToSquare, removeImageFile } from "../images.js";
import { addImage, addProductTokens, setStepWarning } from "../../../db/products.js";
import { Product } from "../../../src/types.js";
import {
  IMAGE_CONCURRENCY,
  PipelineContext,
  PipelineState,
  mapWithConcurrency,
  productBaseName,
  supplierImageInput,
} from "./context.js";

// Stage 4 - improve the quality of the supplier photos and square them.
//
// This is the only derived version a supplier photo gets: gpt-image-2 sharpens
// and cleans up the picture without restyling it, recasts anyone in it for the
// Israeli market, and puts the overlaid captions into Hebrew - then it goes
// through the same sharp squaring step as everything else so the gallery is
// dimensionally consistent.
//
// It is also the only chance to localise the people in a supplier photo. That
// photo ships to the store otherwise untouched, so if the model in it is left
// alone here, it is left alone for good.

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

  await ctx.checkCancelled();
  await ctx.setStage("enhance", 0, pending.length);

  /**
   * The product as it is once research has named it, read once and shared by
   * every worker.
   *
   * A full run draws these photos while research is still identifying the
   * product, so the names this stage writes onto disk are not knowable when it
   * starts. Deferred rather than awaited up front because only the saving needs
   * them: the redraw itself is where all the time goes, and it can happen while
   * research is still out.
   */
  let named: Promise<Product> | undefined;
  const namedProduct = () => {
    if (!named) named = state.researchReady.then(() => ctx.reloadProduct());
    return named;
  };

  let done = 0;

  // Concurrent rather than one at a time: a run is almost entirely waiting on
  // OpenAI, so a product with eight photos took eight render times back to back.
  const results = await mapWithConcurrency(
    pending,
    IMAGE_CONCURRENCY,
    async (image) => {
      let filename: string | null = null;
      try {
        const { bytes, prompt, usage } = await enhanceImage({
          apiKey: ctx.apiKey,
          imageModel: ctx.imageModel,
          image: supplierImageInput(ctx, image.filename),
          signal: ctx.signal,
        });

        // The picture is drawn; now it needs a name. A file written before
        // research landed would carry the fallback stem for good, and that stem
        // is what the store's media library ends up showing.
        const naming = await namedProduct();

        const result = await normalizeToSquare(
          bytes,
          ctx.productId,
          productBaseName(naming)
        );
        filename = result.filename;

        await addImage(ctx.productId, result.filename, {
          source: "gpt_enhanced",
          // A clean shot of the item itself, which is what a listing's main image is.
          tags: ["main product"],
          derivedFromId: image.id,
          // The alt research wrote for the photo this was made from, read from the
          // reloaded product so it is the one written after research landed.
          altHe:
            naming.images.find((img) => img.id === image.id)?.altHe ||
            naming.titleHe ||
            null,
          width: result.width,
          height: result.height,
          promptUsed: prompt,
          durationMs: usage.durationMs,
          tokensUsed: usage.tokens,
        });
        await addProductTokens(ctx.productId, usage.tokens);
        state.counts.enhanced += 1;
      } catch (err) {
        if (filename) await removeImageFile(ctx.productId, filename);
        throw err;
      } finally {
        // Progress counts completions, not starts: with several in flight the
        // index of the one that just finished says nothing useful.
        await ctx.setStage("enhance", ++done, pending.length);
      }
    }
  );

  // Content policy refusals and transient errors are per-image; the rest of the
  // batch already ran, so just record what did not make it.
  for (const [index, result] of results.entries()) {
    if (result.error) {
      ctx.note(`Could not enhance ${pending[index].filename}: ${result.error.message}`);
    }
  }

  // The note explains the loss to whoever is reading the run; this is what the
  // tracker reads, so a step that lost photos does not draw itself as done.
  // Written whatever the count, including zero: this run is the current word on
  // the step, and a clean one clears what an earlier one left behind.
  await setStepWarning(
    ctx.productId,
    "enhance",
    results.filter((result) => result.error).length
  );
}
