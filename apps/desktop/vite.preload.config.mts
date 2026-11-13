import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

/**
 * A sandboxed preload script must be CommonJS and may only pull in `electron`
 * — no Node built-ins, no bare npm imports. Everything else is inlined here.
 */
export default defineConfig({
  // Anchored to this package so `outDir` never follows the caller's cwd
  // (`scripts/dev.mjs` drives these builds from the repo root).
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: {
      '@adamant/desktop-contract': fileURLToPath(
        new URL('../../packages/desktop-contract/src/index.ts', import.meta.url),
      ),
    },
  },
  build: {
    target: 'chrome140',
    outDir: 'dist/preload',
    emptyOutDir: true,
    minify: false,
    sourcemap: 'inline',
    lib: {
      entry: fileURLToPath(new URL('src/preload/index.ts', import.meta.url)),
      formats: ['cjs'],
      fileName: () => 'index.js',
    },
    rollupOptions: {
      external: ['electron'],
    },
  },
})
