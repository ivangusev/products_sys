import { Product, ProductImage } from '../types';

/**
 * Which final-set image the store publishes as the product's featured image.
 *
 * An explicit pick wins, but only while it is still in the final set. Unstarring
 * clears the flag server-side, so this guard covers the moment before that
 * response lands - and any row written before the flag existed.
 *
 * With no pick, research has already answered the question: identifying the
 * product meant examining every supplier photo, and it named the one that shows
 * the item most clearly. That photo is never itself delivered - raw uploads are
 * pipeline inputs, not deliverables - so the default is its enhanced redraw.
 * When that redraw was never starred, or research never ran, the first
 * final-set image stands in.
 *
 * Returns null only for an empty final set, which is also when delivery is
 * disabled.
 */
export const deriveFeaturedImage = (
  product: Product,
  finalSet: ProductImage[]
): ProductImage | null => {
  if (finalSet.length === 0) return null;

  const explicit = finalSet.find((img) => img.isFeatured);
  if (explicit) return explicit;

  // bestImageIndex counts supplier photos in upload order. product.images comes
  // back in that order, and the research stage filtered the same source out of
  // the same list, so the index means the same thing on both sides.
  const supplier = product.images.filter((img) => img.source === 'raw_supplier');
  const best = supplier[product.research?.bestImageIndex ?? -1];

  if (best) {
    const enhanced = finalSet.find(
      (img) => img.source === 'gpt_enhanced' && img.derivedFromId === best.id
    );
    if (enhanced) return enhanced;
  }

  return finalSet[0];
};
