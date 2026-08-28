// The "1+1" deal, as it appears in a product's name.
//
// A product sold two-for-one is listed under its ordinary name with the offer
// appended, and then the offer spelled out in words:
// `סכין גילוח ידני Gillette Vector 3 עם 4 ראשי 3 להבים 1+1 (דיל זוגי, מקבלים 2 יחידות)`.
// Nothing else about the name changes - the offer is a tail on it, not a rewrite
// of it, which is what makes it both applicable and removable without knowing
// anything about the name it is applied to.
//
// Shared by the browser and the pipeline because both of them have to agree on
// exactly one string: the toggle writes it, the delivery ships it, the image
// prompts quote it and the filename builder strips it back off.

/** What gets appended. Written the way it is read, left to right, in any script. */
export const DEAL_SUFFIX = '1+1';

/**
 * The offer in words, after the digits.
 *
 * "1+1" is unambiguous to a shopper looking at a shelf and less so in a search
 * result, where the price beside it is the price of two. This says so, in the
 * listing's own language, and is the part a banner never shows - see
 * stripDealNote.
 */
export const DEAL_NOTE = '(דיל זוגי, מקבלים 2 יחידות)';

/**
 * The offer at the end of a name.
 *
 * Tolerant of spacing (`1 + 1`) so a name that already carries the offer -
 * typed by a supplier, or written by an earlier version of this - is recognised
 * as having it rather than being given a second one.
 */
const DEAL_TAIL = /\s*1\s*\+\s*1\s*$/;

/**
 * The words in brackets, which came after the digits did.
 *
 * Matched loosely - the comma optional, the spacing free - because it is read
 * back off names this wrote before, and a name that lost a space somewhere in a
 * round trip through the store should still lose the whole tail when the deal is
 * turned off rather than half of it.
 */
const DEAL_NOTE_TAIL = /\s*\(\s*דיל\s+זוגי\s*,?\s*מקבלים\s+2\s+יחידות\s*\)\s*$/;

/**
 * The name without the words, but still with the digits.
 *
 * What the image prompts quote: a banner headline reads `זוג 1+1 מתלים יוקרתיים`,
 * and a parenthesis explaining the pricing belongs on a listing rather than
 * drawn across a photograph.
 */
export const stripDealNote = (name: string): string =>
  name.replace(DEAL_NOTE_TAIL, '').trimEnd();

/** The name without the offer at all, whatever spacing it was written with. */
export const stripDealSuffix = (name: string): string =>
  stripDealNote(name).replace(DEAL_TAIL, '').trim();

/** Whether a name already carries the offer, in any of the forms above. */
export const hasDealSuffix = (name: string): boolean =>
  stripDealSuffix(name) !== name.trim();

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
  return base ? `${base} ${DEAL_SUFFIX} ${DEAL_NOTE}` : '';
};

/** The name a product should carry given whether it is a 1+1 deal. */
export const dealName = (name: string, isDeal: boolean): string =>
  isDeal ? withDealSuffix(name) : stripDealSuffix(name);
