// What counts as an uploadable video, shared by the browser and the server.
//
// One list, in src/ rather than server/, because the upload modal filters the
// user's dropped files and the upload route refuses anything the modal let
// through - and the two disagreeing means either a file that is silently
// dropped before it is sent, or one that uploads and is then rejected.

/**
 * The container formats a browser can actually play back.
 *
 * Deliberately narrower than "video/*": the point of accepting a video is that
 * it plays in the lightbox, and .avi/.mkv/.wmv would upload happily and then
 * show a black rectangle. .mov is in because the common case is H.264 in a
 * QuickTime container, which every current browser plays.
 */
export const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm', '.ogv'] as const;

/** For a file input's `accept`, alongside `image/*`. */
export const VIDEO_ACCEPT = VIDEO_EXTENSIONS.join(',');

/** Human-readable, for error messages: "MP4, M4V, MOV, WEBM, OGV". */
export const VIDEO_FORMAT_LIST = VIDEO_EXTENSIONS.map((ext) =>
  ext.slice(1).toUpperCase()
).join(', ');

/**
 * Judged by extension rather than by MIME type: browsers report .mov as
 * anything from video/quicktime to application/octet-stream, and the list that
 * matters is the one the <video> element can open.
 */
export const isSupportedVideo = (filename: string): boolean => {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = filename.slice(dot).toLowerCase();
  return (VIDEO_EXTENSIONS as readonly string[]).includes(ext);
};
