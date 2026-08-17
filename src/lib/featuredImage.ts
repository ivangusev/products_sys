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
 * the item most clearly. An untouched upload is a pipeline input rather than a
 * deliverable, so the default is normally that photo's enhanced redraw - unless
 * the photo was improved in place, in which case it is deliverable itself. When
 * neither is in the final set, or research never ran, the first final-set image
 * stands in.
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

  const best = originalUploads(product)[product.research?.bestImageIndex ?? -1];

  if (best) {
    // "Improve Image" rewrites the upload in place, so the chosen photo can be
    // the deliverable itself rather than something a later stage derived from
    // it. When it is, it needs no redraw to stand in for it.
    if (finalSet.some((img) => img.id === best.id)) return best;

    const enhanced = finalSet.find(
      (img) => img.source === 'gpt_enhanced' && img.derivedFromId === best.id
    );
    if (enhanced) return enhanced;
  }

  return finalSet[0];
};

/**
 * The supplier photos in the order research saw them, which is what its stored
 * bestImageIndex counts.
 *
 * Not simply the raw_supplier rows. "Improve Image" edits an upload in place -
 * same row, same position - but relabels it as AI-edited, because it is no
 * longer the untouched original. Filtering on the label alone would drop it from
 * this list and shift every photo after it up one, quietly repointing the index
 * at a different photograph than the one research picked.
 *
 * The parent link is what separates the two cases: every image the enhance stage
 * produces is a NEW row carrying the id of the upload it came from, so an
 * AI-edited row with no parent can only be an upload that was improved in place.
 */
const originalUploads = (product: Product): ProductImage[] =>
  product.images.filter(
    (img) =>
      img.source === 'raw_supplier' ||
      (img.source === 'gpt_enhanced' && img.derivedFromId === null)
  );
