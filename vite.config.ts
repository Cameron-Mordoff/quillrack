import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  server: {
    // Must match build.devUrl in src-tauri/tauri.conf.json.
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    // WebView2 updates itself; WKWebView is tied to the oldest supported macOS (15).
    target: ['edge130', 'safari18'],
  },
  test: {
    include: ['src/**/*.test.ts'],
  },
});
