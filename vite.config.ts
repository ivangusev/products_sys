import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      // uploads/ is excluded even when watching: the job pipeline writes product
      // images there while running, and without this a write mid-upload triggers
      // a full-page reload that aborts any in-flight uploads to a *different*
      // product in the browser tab.
      watch: process.env.DISABLE_HMR === 'true' ? null : { ignored: ['**/uploads/**'] },
      // Allow external requests from your domain
      // `as const` keeps this typed as the literal `true` Vite expects here
      // (string[] | true) instead of widening to `boolean`.
      allowedHosts: true as const,
    },
  };
});