import fs from "fs";
import path from "path";
import sharp from "sharp";
import { UPLOADS_ROOT } from "./uploads.js";

// Small cached square crops of product images, for the catalog sidebar.
//
// The sidebar renders every product's cover image in a 48px box. Pointing those
// at the original file means the browser downloads a 1600x1600 JPEG (or a 25MB
// supplier upload) to paint 48 pixels - a thousand of them on a full catalog.
// These are ~3KB each instead.
//
// Generated on demand rather than at upload time: the pipeline writes images
// from five different places, every existing image would need backfilling, and
// a thumbnail that is never looked at costs nothing this way.

/** 2x the 48px box the sidebar draws, so it stays sharp on retina displays. */
export const THUMB_SIZE = 96;

/**
 * Cached beside the originals, in a dotfolder so `express.static` (which ignores
 * dotfiles by default) will not serve these directly, and so deleting a product
 * still removes its thumbnails with one recursive rm of uploads/<id>.
 */
const THUMB_DIRNAME = ".thumbs";

const thumbDir = (productId: number) =>
  path.join(UPLOADS_ROOT, String(productId), THUMB_DIRNAME);

/**
 * The cache file for one image. Keyed by the source filename alone, with no
 * content hash or mtime: no writer ever replaces bytes under an existing name -
 * every one goes through reserveFilename, and "Improve Image" writes a new file
 * and deletes the old one rather than overwriting.
 *
 * A name is only free to be handed out again once its file is deleted, and the
 * two places that delete one (the delete-image route, and removeImageFile when a
 * pipeline step fails) both call removeThumbnail, so this cache never outlives
 * its source. What the *browser* caches is kept honest separately, by the `?v=`
 * carried on every image URL - see imageUrl in db/products.ts.
 */
const thumbPath = (productId: number, filename: string) =>
  path.join(thumbDir(productId), `${filename}.webp`);

/**
 * Returns the path to the cached thumbnail, generating it if it does not exist
 * yet. Null when the source image is not on disk, or is not decodable.
 */
export async function getThumbnail(
  productId: number,
  filename: string
): Promise<string | null> {
  const dest = thumbPath(productId, filename);
  try {
    await fs.promises.access(dest);
    return dest;
  } catch {
    /* not generated yet - fall through */
  }

  const source = path.join(UPLOADS_ROOT, String(productId), filename);
  try {
    await fs.promises.access(source);
  } catch {
    return null;
  }

  await fs.promises.mkdir(thumbDir(productId), { recursive: true });

  // Write to a unique temporary name and rename into place, so a half-written
  // file is never readable as a cache hit. `cover` matches how the sidebar draws
  // these (object-cover in a square box), so the crop happens once, here, rather
  // than in the browser on a full-size image.
  const tmp = `${dest}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await sharp(source, { failOn: "error" })
      .rotate() // honour EXIF orientation before cropping
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: "cover", position: "centre" })
      .webp({ quality: 72 })
      .toFile(tmp);

    await fs.promises.rename(tmp, dest);
    return dest;
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});

    // Two requests for the same missing thumbnail race here, and on Windows the
    // loser's rename fails because the destination now exists. That is a cache
    // hit, not an error.
    try {
      await fs.promises.access(dest);
      return dest;
    } catch {
      console.error(`Failed to build thumbnail for ${productId}/${filename}:`, err);
      return null;
    }
  }
}

/** Drops the cached thumbnail for an image that has been deleted. */
export async function removeThumbnail(productId: number, filename: string): Promise<void> {
  await fs.promises.rm(thumbPath(productId, filename), { force: true }).catch(() => {});
}
