import path from "path";
import fs from "fs";

// Where uploaded and generated files live, and how they get their names.
//
// This started inside server.ts for the upload route. The enrichment pipeline
// now writes files too - harvested web images, enhanced photos, generated
// marketing images - and every one of those needs the same atomic
// never-overwrite guarantee, so it lives here rather than being reimplemented.

// One subfolder per product, keyed by product id (titles are blank until the LLM
// step runs, so the id is the only stable, always-available folder key).
export const UPLOADS_ROOT = path.join(process.cwd(), "uploads");

if (!fs.existsSync(UPLOADS_ROOT)) {
  fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
}

export const getProductUploadDir = (productId: number | string) => {
  const dir = path.join(UPLOADS_ROOT, String(productId));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
};

// Windows refuses these as filenames regardless of extension.
const RESERVED_DEVICE_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

// Characters Windows will not accept in a filename.
const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*]/g;

/** Drops C0 control characters and DEL by code point, so no escapes in source. */
const stripControlChars = (value: string): string =>
  Array.from(value)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code > 31 && code !== 127;
    })
    .join("");

/**
 * Makes a name safe to put on disk while keeping it readable.
 *
 * Deliberately a blocklist, not an allowlist: pipeline files are named after the
 * Hebrew product name, and the obvious `[^a-zA-Z0-9_-]` allowlist erases every
 * Hebrew character, leaving a string of underscores. So strip only what is
 * genuinely illegal and let any letter through. Spaces are kept: product names
 * contain them, and the files are named after the product as it reads.
 */
export const sanitizeBaseName = (name: string): string => {
  const cleaned = stripControlChars(name)
    .replace(ILLEGAL_FILENAME_CHARS, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    // Windows silently drops trailing dots and spaces, which would desync the
    // name on disk from the name stored in the database.
    .replace(/[. ]+$/, "")
    // Long enough for a product name, short enough that the result stays inside
    // the 255-byte filename limit once Hebrew is UTF-8 encoded at 2 bytes each.
    .slice(0, 100)
    .trim();

  if (!cleaned || RESERVED_DEVICE_NAMES.test(cleaned)) return "image";
  return cleaned;
};

/**
 * Claims a filename without ever overwriting an existing file - if the name is
 * taken, append " (1)", " (2)", and so on.
 *
 * Reservation is atomic: uploads and pipeline stages run in parallel, so an
 * existsSync-then-write check would let two writers racing on the same name both
 * settle on the same candidate, and the second INSERT would then trip
 * uq_product_images_file. Creating with the "wx" flag claims the name at the
 * filesystem level instead. The caller then writes over the empty placeholder
 * (multer truncates it when it opens the file for writing).
 */
export const reserveFilename = (dir: string, originalName: string) => {
  const ext = path.extname(originalName);
  const base = sanitizeBaseName(path.basename(originalName, ext));

  let counter = 0;
  for (;;) {
    const candidate = counter === 0 ? `${base}${ext}` : `${base} (${counter})${ext}`;
    try {
      fs.closeSync(fs.openSync(path.join(dir, candidate), "wx"));
      return candidate;
    } catch (err: any) {
      if (err.code !== "EEXIST") throw err;
      counter += 1;
    }
  }
};
