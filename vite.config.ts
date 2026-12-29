import { defineConfig } from 'vite';

// Browsers check these files with the server each time. Keeping them for longer could keep a copy
// that was fetched while an update was still rolling out.
export default defineConfig({
  build: { target: 'es2023', assetsDir: 'static', modulePreload: { polyfill: false } },
});
