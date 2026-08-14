import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { getProductUploadDir, reserveFilename } from "./uploads.js";

// Pulling a still frame out of an uploaded video - the fallback path.
//
// The browser normally does this itself and uploads the frame alongside the
// video (see src/lib/videoPoster.ts), because the deployed container has no
// ffmpeg and putting one there costs either a rebuilt image or ~110MB of
// node_modules. This runs only when the browser could not decode the file.
//
// sharp cannot decode video, so everything here shells out to ffmpeg/ffprobe,
// and both are treated as optional: a machine without them still accepts video
// uploads, they just arrive without a poster frame and the UI draws a
// placeholder. A missing poster is a cosmetic loss, not a reason to refuse a file.
//
// What counts as an uploadable video lives in src/lib/media.ts, because the
// upload modal filters on the same list before anything is sent.
export { VIDEO_FORMAT_LIST, isSupportedVideo } from "../src/lib/media.js";

/** How long either tool may run before it is killed. */
const FFMPEG_TIMEOUT_MS = 30_000;

/** Logged once rather than on every upload - the reason never changes. */
let missingToolWarned = false;

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** True when the binary is not on PATH at all. */
  missing: boolean;
}

function run(command: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";

    const child = spawn(command, args, { windowsHide: true });
    const timer = setTimeout(() => child.kill("SIGKILL"), FFMPEG_TIMEOUT_MS);

    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));

    child.on("error", (err: any) => {
      clearTimeout(timer);
      const missing = err?.code === "ENOENT";
      if (missing && !missingToolWarned) {
        missingToolWarned = true;
        console.warn(
          `${command} is not on PATH - uploaded videos will be stored without a poster frame.`
        );
      }
      resolve({ code: null, stdout, stderr: String(err?.message ?? err), missing });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, missing: false });
    });
  });
}

export interface VideoProbe {
  /** Seconds. Null when ffprobe could not read it (some streamed .mov files). */
  durationSec: number | null;
  width: number | null;
  height: number | null;
}

/** Reads duration and pixel dimensions. Every field is null when ffprobe is absent. */
export async function probeVideo(filePath: string): Promise<VideoProbe> {
  const result = await run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height:format=duration",
    "-of",
    "default=noprint_wrappers=1",
    filePath,
  ]);

  if (result.code !== 0) return { durationSec: null, width: null, height: null };

  const read = (key: string): number | null => {
    const match = new RegExp(`^${key}=(.+)$`, "m").exec(result.stdout);
    const value = match ? Number(match[1]) : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
  };

  return {
    durationSec: read("duration"),
    // SMALLINT UNSIGNED columns - clamp rather than letting an 8K source fail the insert.
    width: Math.min(read("width") ?? 0, 65535) || null,
    height: Math.min(read("height") ?? 0, 65535) || null,
  };
}

/**
 * Where in the clip to grab the still from.
 *
 * A random point in the middle 70% rather than the first frame: supplier videos
 * routinely open on a fade, a logo card or an empty set, and frame zero is the
 * one frame guaranteed not to show the product. Excluding the tail avoids the
 * same problem at the other end (an outro, or a seek past the last frame).
 */
const randomSeekPoint = (durationSec: number | null): number => {
  if (!durationSec || durationSec < 2) return 0;
  return durationSec * (0.15 + Math.random() * 0.7);
};

export interface PreparedVideo {
  /** Bare filename of the extracted key frame, or null if none could be made. */
  posterFilename: string | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
}

/**
 * Extracts a key frame from an uploaded video and writes it beside the video as
 * a .jpg, returning what the image row should record.
 *
 * `-ss` before `-i` is deliberate: it makes ffmpeg seek by keyframe rather than
 * decoding up to the timestamp, which is both far faster and gives exactly what
 * was asked for - an actual key frame, not an interpolated one.
 *
 * Never throws. A video the tools cannot read still uploads; it just has no
 * poster, and the card shows a play placeholder instead of a still.
 */
export async function prepareVideo(
  productId: number,
  filename: string
): Promise<PreparedVideo> {
  const dir = getProductUploadDir(productId);
  const source = path.join(dir, filename);

  const probe = await probeVideo(source);
  const empty: PreparedVideo = {
    posterFilename: null,
    width: probe.width,
    height: probe.height,
    durationSec: probe.durationSec,
  };

  // Claimed the same way multer claims an upload name: reserveFilename creates
  // an empty placeholder atomically, and ffmpeg -y writes over it. Nothing can
  // take the name in between, so a second video called "95.mp4 (1)" cannot
  // collide with this poster.
  const base = path.basename(filename, path.extname(filename));
  let posterFilename: string;
  try {
    posterFilename = reserveFilename(dir, `${base}.poster.jpg`);
  } catch (err) {
    console.error(`Failed to reserve a poster name for ${productId}/${filename}:`, err);
    return empty;
  }

  const dest = path.join(dir, posterFilename);
  const result = await run("ffmpeg", [
    "-v",
    "error",
    "-ss",
    randomSeekPoint(probe.durationSec).toFixed(3),
    "-i",
    source,
    "-frames:v",
    "1",
    // Cap the long edge: a 4K frame as a card thumbnail is pure waste, and the
    // grid draws these at a few hundred pixels. -2 keeps the aspect ratio and an
    // even dimension, which JPEG's chroma subsampling requires.
    "-vf",
    "scale='min(1600,iw)':-2",
    "-q:v",
    "3",
    "-y",
    dest,
  ]);

  // A seek past the end yields exit code 0 and a zero-byte file, so the size is
  // checked rather than trusted.
  let ok = result.code === 0;
  if (ok) {
    try {
      ok = (await fs.promises.stat(dest)).size > 0;
    } catch {
      ok = false;
    }
  }

  if (!ok) {
    if (!result.missing) {
      console.error(
        `Failed to extract a poster frame from ${productId}/${filename}: ${result.stderr.trim()}`
      );
    }
    await fs.promises.rm(dest, { force: true }).catch(() => {});
    return empty;
  }

  return { ...empty, posterFilename };
}
