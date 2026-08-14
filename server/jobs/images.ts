import fs from "fs";
import path from "path";
import sharp from "sharp";
import { getProductUploadDir, reserveFilename } from "../uploads.js";
import { removeThumbnail } from "../thumbnails.js";

// Deterministic image work: squaring, resizing, sharpening and encoding.
//
// None of this belongs in an LLM. Asking a generative model to "resize" an image
// means asking it to repaint the product, which is both far slower and a licence
// to quietly change what you are selling. sharp does it exactly, in milliseconds,
// for free. The generative model is used only where genuine new pixels are
// wanted - see openai.ts.

/**
 * WooCommerce shows products in square grids and zooms on the detail page.
 * 1600x1600 is comfortably above the common 800px display size (so zoom stays
 * crisp) while keeping files small enough to stay fast.
 */
export const TARGET_SIZE = 1600;

export class ImageError extends Error {}

export interface NormalizedResult {
  filename: string;
  width: number;
  height: number;
}

/**
 * Squares an image onto a white canvas, resizes to TARGET_SIZE, sharpens, and
 * writes it as JPEG beside the original.
 *
 * `contain` rather than `cover`: cropping a product photo to fill a square is how
 * you end up with catalog images missing the top of the item. Padding is white
 * because that is what a WooCommerce product grid sits on.
 */
export async function normalizeToSquare(
  input: Buffer,
  productId: number,
  baseName: string
): Promise<NormalizedResult> {
  const output = await sharp(input, { failOn: "error" })
    .rotate() // honour EXIF orientation before measuring anything
    .resize(TARGET_SIZE, TARGET_SIZE, {
      fit: "contain",
      background: { r: 255, g: 255, b: 255, alpha: 1 },
      withoutEnlargement: false,
    })
    .flatten({ background: { r: 255, g: 255, b: 255 } }) // drop alpha - JPEG has none
    .sharpen({ sigma: 1, m1: 0.5, m2: 2 })
    .jpeg({ quality: 88, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();

  const dir = getProductUploadDir(productId);
  const filename = reserveFilename(dir, `${baseName}.jpg`);
  await fs.promises.writeFile(path.join(dir, filename), output);

  return { filename, width: TARGET_SIZE, height: TARGET_SIZE };
}

/** Writes already-final bytes (e.g. a model's PNG output) under a reserved name. */
export async function writeImageFile(
  bytes: Buffer,
  productId: number,
  baseName: string,
  ext = ".jpg"
): Promise<string> {
  const dir = getProductUploadDir(productId);
  const filename = reserveFilename(dir, `${baseName}${ext}`);
  await fs.promises.writeFile(path.join(dir, filename), bytes);
  return filename;
}

export function readImageFile(productId: number, filename: string): Buffer {
  const filePath = path.join(getProductUploadDir(productId), filename);
  try {
    return fs.readFileSync(filePath);
  } catch {
    throw new ImageError(`Image file is missing on disk: ${filename}`);
  }
}

/** Deletes a file the pipeline wrote, ignoring an already-missing file. */
export async function removeImageFile(productId: number, filename: string): Promise<void> {
  try {
    await fs.promises.unlink(path.join(getProductUploadDir(productId), filename));
  } catch {
    /* already gone - nothing to undo */
  }
  // Filenames are never reused, so a leftover thumbnail would just be an orphan
  // taking up space - but the sidebar could also still be pointing at it.
  await removeThumbnail(productId, filename);
}

/** Encodes bytes as a data URL for the Responses API image inputs. */
export function toDataUrl(bytes: Buffer, mime = "image/jpeg"): string {
  return `data:${mime};base64,${bytes.toString("base64")}`;
}
