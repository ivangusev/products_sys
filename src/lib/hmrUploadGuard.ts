// Vite's dev server pushes a full-page reload whenever its watcher sees a file
// change outside the module graph - including product images the job pipeline
// writes into uploads/ while it runs (see vite.config.ts for the main fix,
// excluding uploads/ from the watch). This is a second line of defense: while
// the upload modal is open, an unrelated reload trigger must not be allowed to
// abort in-flight uploads or wipe the user's selected file list.
//
// Throwing inside a 'vite:beforeFullReload' listener is how Vite's HMR client
// cancels the pending reload - it's an intentional escape hatch, not a hack
// around a private API. Production builds have no HMR client, so this is a
// no-op there.
let suppress = false;

export const setSuppressFullReload = (value: boolean) => {
  suppress = value;
};

if (import.meta.hot) {
  import.meta.hot.on('vite:beforeFullReload', () => {
    if (suppress) {
      throw '[upload-in-progress] suppressing full reload';
    }
  });
}
