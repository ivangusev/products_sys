import {
  generateMarketingImage,
  tagForGeneratedKind,
  BANNER_KINDS,
  SuggestedImage,
} from "../openai.js";
import { normalizeToSquare, removeImageFile } from "../images.js";
import { addImage } from "../../../db/products.js";
import { ImageKind } from "../../../src/types.js";
import {
  PipelineContext,
  PipelineState,
  generatedBaseName,
  productBaseName,
  supplierImageUrl,
} from "./context.js";

// Stage 5 - create new marketing images that do not exist anywhere yet.
//
// Which types are produced is decided by the research stage from what the product
// actually is, so a wall bracket gets an installation sequence and a garment gets
// colour variants, rather than every product getting the same six pictures.

/** Cost ceiling per run. The research stage is also asked for at most this many. */
const MAX_GENERATED = Math.max(0, Number(process.env.ENRICH_MAX_GENERATED) || 4);

/** Every product gets at least this many banner images, whatever the model picked. */
const MIN_BANNERS = 2;

/**
 * Chooses what to generate, honouring the model's picks but guaranteeing banners.
 *
 * The model is free to decide a product wants two lifestyle scenes and nothing
 * else, which would leave the listing with no banner at all. Banners are the
 * images that actually carry the selling copy, so a shortfall is topped up from
 * the banner-capable kinds, and if the budget is already full the topped-up
 * banners displace scene images from the end rather than raising the spend.
 */
function pickImages(
  suggested: SuggestedImage[],
  existingKinds: Set<ImageKind | null>,
  fallbackStem: string
): SuggestedImage[] {
  const chosen = suggested.slice(0, MAX_GENERATED);
  const targetBanners = Math.min(MIN_BANNERS, MAX_GENERATED);

  const isBanner = (s: SuggestedImage) => tagForGeneratedKind(s.kind) === "banner";
  const missing = targetBanners - chosen.filter(isBanner).length;
  if (missing <= 0) return chosen;

  const taken = new Set(chosen.map((s) => s.kind));
  const available = BANNER_KINDS.filter((k) => !taken.has(k) && !existingKinds.has(k));

  for (const kind of available.slice(0, missing)) {
    // No model-authored SEO name for a kind it did not pick, so compose one.
    const filler: SuggestedImage = { kind, seoNameHe: `${fallbackStem}-${kind}` };

    if (chosen.length < MAX_GENERATED) {
      chosen.push(filler);
      continue;
    }
    // Budget full: drop the last non-banner to make room.
    const victim = chosen.map(isBanner).lastIndexOf(false);
    if (victim === -1) break;
    chosen[victim] = filler;
  }

  return chosen;
}

export async function runGenerate(
  ctx: PipelineContext,
  state: PipelineState
): Promise<void> {
  if (MAX_GENERATED === 0) return;

  const research = state.research;
  if (!research) return;

  const product = await ctx.reloadProduct();

  const supplierImages = product.images.filter((img) => img.source === "raw_supplier");
  if (supplierImages.length === 0) return;

  // Hebrew text is the whole point of these images; without a Hebrew name the
  // captions would come out in English, which is exactly what was asked against.
  if (!product.titleHe.trim()) {
    ctx.note("Skipped image generation: no Hebrew product name was produced");
    return;
  }

  // A re-run tops up missing types rather than making a second set.
  const existingKinds = new Set(
    product.images.filter((img) => img.source === "gpt_created").map((img) => img.kind)
  );

  const wanted = pickImages(
    research.suggestedImages.filter((s) => !existingKinds.has(s.kind)),
    existingKinds,
    productBaseName(product)
  );

  if (wanted.length === 0) return;

  await ctx.setStage("generate", 0, wanted.length);

  for (const [index, { kind, seoNameHe }] of wanted.entries()) {
    await ctx.checkCancelled();
    await ctx.setStage("generate", index + 1, wanted.length);

    // A different supplier photo each time, picked at random. Always seeding from
    // the first upload meant every generated image inherited that one angle, so a
    // product photographed from the back first got a whole gallery shot from the
    // back. Sampling spreads the angles across the set.
    const reference = supplierImages[Math.floor(Math.random() * supplierImages.length)];
    const referenceUrl = supplierImageUrl(ctx, reference.filename);

    let filename: string | null = null;
    try {
      const { bytes, prompt } = await generateMarketingImage({
        apiKey: ctx.apiKey,
        model: ctx.model,
        imageModel: ctx.imageModel,
        kind,
        productNameEn: product.title,
        productNameHe: product.titleHe,
        referenceImageDataUrl: referenceUrl,
        signal: ctx.signal,
      });

      // The model's Hebrew SEO name, so the file is descriptive in the media
      // library and in the image URL that ends up on the storefront.
      const result = await normalizeToSquare(
        bytes,
        ctx.productId,
        generatedBaseName(seoNameHe, kind, product)
      );
      filename = result.filename;

      await addImage(ctx.productId, result.filename, {
        source: "gpt_created",
        kind,
        // Carries Hebrew copy -> banner; a plain scene -> lifestyle.
        tags: [tagForGeneratedKind(kind)],
        altHe: product.titleHe,
        width: result.width,
        height: result.height,
        promptUsed: prompt,
      });
      state.counts.generated += 1;
    } catch (err: any) {
      if (err?.name === "AbortError") throw err;
      if (filename) await removeImageFile(ctx.productId, filename);
      ctx.note(`Could not generate the ${kind} image: ${err.message}`);
    }
  }
}
