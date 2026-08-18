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
 * the photo itself is in the final set, which older data can have. When neither
 * is in the final set, or research never ran, the first final-set image stands
 * in.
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
    // The chosen photo can be a deliverable itself rather than something a later
    // stage derived from it - "Improve Image" used to rewrite an upload in place,
    // and products edited before that changed still carry such rows. When it is
    // in the final set, it needs no redraw to stand in for it.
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
 * Not simply the raw_supplier rows. "Improve Image" used to edit an upload in
 * place - same row, same position - relabelling it AI-edited because it was no
 * longer the untouched original. It now adds a separate image instead and leaves
 * the upload alone, but products improved before that still hold those rows, and
 * filtering on the label alone would drop them from this list and shift every
 * photo after them up one, quietly repointing the index at a different
 * photograph than the one research picked.
 *
 * The parent link is what separates the two cases: every image derived from an
 * upload is a NEW row carrying that upload's id, so an AI-edited row with no
 * parent can only be an upload that was improved in place under the old rule.
 */
const originalUploads = (product: Product): ProductImage[] =>
  product.images.filter(
    (img) =>
      img.source === 'raw_supplier' ||
      (img.source === 'gpt_enhanced' && img.derivedFromId === null)
  );
