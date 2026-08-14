// Pulling a still frame out of a video in the browser, before it is uploaded.
//
// The server can do this with ffmpeg, but the deployed container has no ffmpeg
// and adding one costs either a rebuilt image or ~110MB of node_modules. The
// browser already holds the file the user just picked and already has a video
// decoder, so it extracts the frame itself and sends it along with the upload.
// The server then has nothing to install and nothing to shell out to.
//
// Every failure path returns null rather than throwing: a poster is what the
// card draws, not what makes the upload valid. A video whose frame could not be
// grabbed still uploads, and the card falls back to a placeholder.

/** Long edge of the extracted frame. The card draws these a few hundred px wide. */
const MAX_EDGE = 1600;

/** Beyond this the browser is not going to decode the file - give up and upload. */
const EXTRACT_TIMEOUT_MS = 20_000;

export interface VideoPoster {
  /** JPEG of the extracted frame, named after the video. */
  file: File;
  /** The video's own pixel dimensions - not the poster's, which may be scaled. */
  width: number;
  height: number;
}

/**
 * Where in the clip to grab the still from.
 *
 * A random point in the middle 70% rather than the first frame: supplier videos
 * routinely open on a fade, a logo card or an empty set, and frame zero is the
 * one frame guaranteed not to show the product. Excluding the tail avoids the
 * same problem at the other end.
 */
const randomSeekPoint = (durationSec: number): number => {
  if (!Number.isFinite(durationSec) || durationSec < 2) return 0;
  return durationSec * (0.15 + Math.random() * 0.7);
};

/** Resolves on the first of these events, or rejects on error/timeout. */
const once = (el: HTMLVideoElement, event: string, timeoutMs: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const cleanup = () => {
      el.removeEventListener(event, onDone);
      el.removeEventListener('error', onError);
      clearTimeout(timer);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error(`video ${event} failed`));
    };
    const timer = setTimeout(onError, timeoutMs);
    el.addEventListener(event, onDone, { once: true });
    el.addEventListener('error', onError, { once: true });
  });

/**
 * Waits until the seeked-to frame is actually painted and safe to draw.
 *
 * `seeked` says the seek finished, not that a frame is ready to composite, and
 * on a cold decode drawing straight after it can yield a blank canvas.
 * requestVideoFrameCallback fires only once a frame has been presented, which is
 * exactly the guarantee needed - it just isn't in Firefox yet, hence the wait.
 */
const frameReady = (el: HTMLVideoElement): Promise<void> => {
  const rvfc = (el as any).requestVideoFrameCallback;
  if (typeof rvfc !== 'function') {
    return new Promise((resolve) => setTimeout(resolve, 120));
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    rvfc.call(el, done);
    // Some browsers never fire it on a paused, never-played element.
    setTimeout(done, 500);
  });
};

/**
 * Decodes the video far enough to grab one frame from a random point in it, and
 * returns that frame as a JPEG ready to upload beside the video.
 *
 * Null when the browser cannot decode the file, or takes too long trying.
 */
export async function extractVideoPoster(file: File): Promise<VideoPoster | null> {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');

  // Attached rather than detached, because Safari will not decode a video that
  // is not in the document. Kept out of the layout and out of the way: one
  // transparent pixel, fixed, and unclickable.
  video.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;
  document.body.appendChild(video);

  try {
    await once(video, 'loadedmetadata', EXTRACT_TIMEOUT_MS);

    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return null;

    // A stream with no known duration (some WebM recordings report Infinity)
    // cannot be sampled proportionally, so take an early frame instead.
    const seekTo = Number.isFinite(video.duration)
      ? randomSeekPoint(video.duration)
      : Math.min(1, video.duration || 0);

    // Seeking to exactly 0 on an already-loaded video fires no `seeked` event,
    // so only wait for one when the position actually moves.
    if (seekTo > 0) {
      video.currentTime = seekTo;
      await once(video, 'seeked', EXTRACT_TIMEOUT_MS);
    }
    await frameReady(video);

    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    // Even dimensions: JPEG chroma subsampling halves them, and an odd edge
    // costs a row of fringing for nothing.
    canvas.width = Math.max(2, Math.round((width * scale) / 2) * 2);
    canvas.height = Math.max(2, Math.round((height * scale) / 2) * 2);

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85)
    );
    if (!blob) return null;

    // Named after the video, minus its extension, so the file sitting beside it
    // on disk is recognisable as its poster rather than an unrelated jpg.
    const dot = file.name.lastIndexOf('.');
    const stem = dot > 0 ? file.name.slice(0, dot) : file.name;

    return {
      file: new File([blob], `${stem}.poster.jpg`, { type: 'image/jpeg' }),
      width,
      height,
    };
  } catch {
    // A codec the browser cannot open, or a decode that never finished. The
    // upload carries on without a poster.
    return null;
  } finally {
    // Order matters: detach and clear the source before revoking, or the browser
    // is left holding a src that no longer resolves.
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(objectUrl);
  }
}
