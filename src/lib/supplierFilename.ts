// Suppliers name product photos after the product id, letting Windows append a
// duplicate counter: "95.png", "95 (2).png", "95 (3).png" are all photos of
// product 95. That number is the only link between a dropped folder of images
// and the product row they belong to, so importing reads the id back out of the
// filename rather than minting a fresh AUTO_INCREMENT one.

/**
 * The whole basename must be the id, optionally followed by a bracketed
 * counter. Deliberately strict, and anchored at both ends: a loose "leading
 * digits" rule turns "2024-catalog.jpg" into product 2024 and files a real
 * import under a nonsense id. Anything that does not match is reported as
 * "no id" and surfaces as a warning the user can see, which is the safe
 * failure - a wrong id is silent and lands images on someone else's product.
 *
 * Capped at 9 digits: comfortably inside both BIGINT and Number.MAX_SAFE_INTEGER,
 * and long enough for any real catalog number.
 */
const SUPPLIER_NAME = /^(\d{1,9})(?:\s*\(\d+\))?$/;

/** The product id encoded in a supplier filename, or null if it carries none. */
export const parseProductIdFromFilename = (filename: string): number | null => {
  // Strip the extension only - "95 (3).png" -> "95 (3)". A leading dot is part
  // of the name, not an extension, so lastIndexOf beyond position 0.
  const dot = filename.lastIndexOf('.');
  const base = (dot > 0 ? filename.slice(0, dot) : filename).trim();

  const match = SUPPLIER_NAME.exec(base);
  if (!match) return null;

  const id = Number(match[1]);
  return id > 0 ? id : null;
};

export type ResolvedProductId =
  /** Exactly one id across the batch - the product to create. */
  | { status: 'ok'; productId: number; namedFiles: number }
  /** Not one file carries a parseable id. */
  | { status: 'none' }
  /** Files disagree. One upload is one product, so this cannot be resolved. */
  | { status: 'conflict'; ids: number[] };

/**
 * Picks the product id for a batch of files.
 *
 * Not every file has to be named after the product - one that is, is enough,
 * and the rest ride along into the same product. Two different ids in one
 * batch is a mistake rather than a merge: a single upload creates a single
 * product, so it is refused instead of silently picking a winner.
 */
export const resolveProductId = (filenames: string[]): ResolvedProductId => {
  const parsed = filenames
    .map(parseProductIdFromFilename)
    .filter((id): id is number => id !== null);

  const ids = [...new Set(parsed)].sort((a, b) => a - b);

  if (ids.length === 0) return { status: 'none' };
  if (ids.length > 1) return { status: 'conflict', ids };
  return { status: 'ok', productId: ids[0], namedFiles: parsed.length };
};
