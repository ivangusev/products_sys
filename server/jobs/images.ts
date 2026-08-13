import fs from "fs";
import path from "path";
import sharp from "sharp";
import { getProductUploadDir, reserveFilename } from "../uploads.js";
import { removeThumbnail } from "../thumbnails.js";

// Deterministic image work: squaring, resizing, sharpening, encoding, and the
// safe handling of bytes downloaded from the open web.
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

/** Reject anything too small to be worth attaching to a catalog entry. */
const MIN_SOURCE_EDGE = 600;

/** A single hostile or broken download must not be able to exhaust memory. */
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10_000;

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

/**
 * A perceptual fingerprint, used to spot the same picture arriving twice from
 * different URLs. Duplicate hero shots across retailer sites are the single most
 * common thing harvesting turns up.
 *
 * This is a difference hash: reduce to 9x8 grayscale, then record one bit per
 * adjacent pixel pair for whether brightness went up or down. Because it stores
 * *relative* brightness, JPEG re-encoding and rescaling - which shift absolute
 * pixel values slightly and would change a cryptographic digest completely -
 * leave the bits intact.
 *
 * Compare with hammingDistance, never with ===: near-identical images differ by
 * a few bits, not zero.
 */
export async function contentHash(input: Buffer): Promise<string> {
  const W = 9;
  const H = 8;
  const pixels = await sharp(input, { failOn: "none" })
    .rotate()
    .resize(W, H, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer();

  let bits = "";
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W - 1; x++) {
      bits += pixels[y * W + x] < pixels[y * W + x + 1] ? "1" : "0";
    }
  }

  // 64 bits -> 16 hex chars.
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

/** Number of differing bits between two contentHash values. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return Number.MAX_SAFE_INTEGER;

  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    let diff = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (diff) {
      distance += diff & 1;
      diff >>= 1;
    }
  }
  return distance;
}

/**
 * Whether an image is effectively one already held.
 *
 * A threshold rather than an exact match, because re-encoded and rescaled copies
 * of one photo land a few bits apart. 6 of 64 bits is tight enough that two
 * genuinely different photos of the same product still both survive.
 */
export function isDuplicate(hash: string, seen: Iterable<string>, threshold = 6): boolean {
  for (const existing of seen) {
    if (hammingDistance(hash, existing) <= threshold) return true;
  }
  return false;
}

export interface DownloadedImage {
  bytes: Buffer;
  width: number;
  height: number;
  hash: string;
}

/**
 * Fetches an image URL found by web search and proves it is really a usable image.
 *
 * These URLs are attacker-influenced in the weak sense that the model picked them
 * off arbitrary web pages, so nothing is trusted: the response is size-capped
 * while streaming (a Content-Length header is a claim, not a fact), decoded
 * through sharp (which is the actual proof it is an image), and rejected unless
 * it is large enough to be worth using.
 *
 * Returns null for every expected failure - a dead link or a 404 page is normal
 * during harvesting and must not fail the run.
 */
export async function downloadImage(
  url: string,
  signal: AbortSignal
): Promise<DownloadedImage | null> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), DOWNLOAD_TIMEOUT_MS);

  // Either the job being stopped or the per-download timeout should abort this.
  const onStop = () => timeout.abort();
  signal.addEventListener("abort", onStop);

  try {
    const res = await fetch(url, {
      signal: timeout.signal,
      redirect: "follow",
      headers: {
        // Some CDNs serve a placeholder to clients that look like bare scripts.
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8",
      },
    });

    if (!res.ok || !res.body) return null;

    const type = res.headers.get("content-type") || "";
    if (type && !type.startsWith("image/")) return null;

    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_DOWNLOAD_BYTES) return null;

    // Cap while reading rather than trusting content-length.
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > MAX_DOWNLOAD_BYTES) return null;
      chunks.push(Buffer.from(chunk));
    }

    const bytes = Buffer.concat(chunks);

    // The real validation: undecodable bytes throw here and are discarded.
    const meta = await sharp(bytes, { failOn: "error" }).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (width < MIN_SOURCE_EDGE || height < MIN_SOURCE_EDGE) return null;

    return { bytes, width, height, hash: await contentHash(bytes) };
  } catch {
    // Timeout, DNS failure, TLS error, non-image payload - all just "skip it".
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onStop);
  }
}

/** Encodes bytes as a data URL for the Responses API image inputs. */
export function toDataUrl(bytes: Buffer, mime = "image/jpeg"): string {
  return `data:${mime};base64,${bytes.toString("base64")}`;
}
