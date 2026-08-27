// The "1+1" deal, as it appears in a product's name.
//
// A product sold two-for-one is listed under its ordinary name with the offer
// appended: `סכין גילוח ידני Gillette Vector 3 עם 4 ראשי 3 להבים 1+1`. Nothing
// else about the name changes - the offer is a tail on it, not a rewrite of it,
// which is what makes it both applicable and removable without knowing anything
// about the name it is applied to.
//
// Shared by the browser and the pipeline because both of them have to agree on
// exactly one string: the toggle writes it, the delivery ships it, the image
// prompts quote it and the filename builder strips it back off.

/** What gets appended. Written the way it is read, left to right, in any script. */
export const DEAL_SUFFIX = '1+1';

/**
 * The offer at the end of a name.
 *
 * Tolerant of spacing (`1 + 1`) so a name that already carries the offer -
 * typed by a supplier, or written by an earlier version of this - is recognised
 * as having it rather than being given a second one.
 */
const DEAL_TAIL = /\s*1\s*\+\s*1\s*$/;

export const hasDealSuffix = (name: string): boolean => DEAL_TAIL.test(name);

/** The name without the offer, whatever spacing it was written with. */
export const stripDealSuffix = (name: string): string =>
  name.replace(DEAL_TAIL, '').trim();

/**
 * The name with the offer on the end, exactly once.
 *
 * An empty name stays empty: a product whose research has not run yet has no
 * name to make an offer out of, and a product called "1+1" would be worse than
 * one still waiting to be named. The toggle is still remembered, and the name
 * picks the offer up when research finally writes one.
 */
export const withDealSuffix = (name: string): string => {
  const base = stripDealSuffix(name);
  return base ? `${base} ${DEAL_SUFFIX}` : '';
};

/** The name a product should carry given whether it is a 1+1 deal. */
export const dealName = (name: string, isDeal: boolean): string =>
  isDeal ? withDealSuffix(name) : stripDealSuffix(name);
