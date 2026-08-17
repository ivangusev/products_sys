import { Product, ProductImage } from '../types';
import { deriveFeaturedImage } from './featuredImage';

// Which of a product's assets go to the store, and in what order.
//
// Shared deliberately: the server builds the real payload from these and the
// workspace draws its preview from them, so "what will be sent" and "what was
// sent" cannot drift apart. Pure selectors only - nothing here touches the
// network or the filesystem, which is what lets the browser import it.

/** The store caps a create call at twenty images. */
export const MAX_DELIVERED_IMAGES = 20;

/**
 * The idempotency key the store dedupes on.
 *
 * Derived from the product id rather than stored, so it is the same string on
 * every attempt for the life of the product. That is the point: re-posting it
 * returns the original remote job instead of creating a second listing, which
 * makes a retry after a timeout safe.
 */
export const externalIdFor = (productId: number) => `pms-${productId}`;

/** The deliverable set: starred, not a raw upload, not a video. */
export const deliverableImages = (product: Product): ProductImage[] =>
  product.images.filter(
    (img) => img.inFinalSet && img.source !== 'raw_supplier' && !img.isVideo
  );

/**
 * The gallery, in the order the store receives it, capped at what it accepts.
 *
 * The featured pick leads because the store makes the first image the product's
 * own featured image. The rest keep the order the gallery shows.
 */
export const orderedDeliveryImages = (product: Product): ProductImage[] => {
  const deliverable = deliverableImages(product);
  const featured = deriveFeaturedImage(product, deliverable);

  const ordered = featured
    ? [featured, ...deliverable.filter((img) => img.id !== featured.id)]
    : deliverable;

  return ordered.slice(0, MAX_DELIVERED_IMAGES);
};

/**
 * The banner the store shows above the product, as a custom field.
 *
 * The NAS banner specifically - the generated lifestyle shot carrying a headline
 * and a call to action, which is what that slot is for. Not the featured pick,
 * which is a plain photograph of the product and leads the gallery instead.
 *
 * Taken from all of the product's images rather than only the final set: this is
 * its own field, not a gallery entry, so it is delivered whether or not the user
 * starred it. The newest wins when a product has been given more than one.
 */
export const bannerImage = (product: Product): ProductImage | null => {
  const banners = product.images.filter((img) => img.kind === 'nasbanner' && !img.isVideo);
  return banners.length > 0 ? banners[banners.length - 1] : null;
};

/** The first video the user uploaded, which is the one that gets embedded. */
export const primaryVideo = (product: Product): ProductImage | null =>
  product.images.find((img) => img.isVideo) ?? null;

/**
 * The store lists in Hebrew. English is a fallback rather than a silent
 * substitute - a product delivered under its English name is wrong, but an
 * undeliverable product is worse, and the name is visible for correction.
 * Empty when the product has no name at all, which is not deliverable.
 */
export const deliveryName = (product: Product): string =>
  product.titleHe.trim() || product.title.trim();
