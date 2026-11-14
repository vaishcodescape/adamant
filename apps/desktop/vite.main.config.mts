import { builtinModules } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

/**
 * The main process is bundled to CommonJS: Electron's entry point stays CJS so
 * that it can sit alongside the sandboxed (CJS-only) preload script.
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
    target: 'node22',
    outDir: 'dist/main',
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    lib: {
      entry: {
        index: fileURLToPath(new URL('src/main/index.ts', import.meta.url)),
        'local-host': fileURLToPath(new URL('src/main/local-host.ts', import.meta.url)),
      },
      formats: ['cjs'],
      fileName: (_format, name) => `${name}.js`,
    },
    rollupOptions: {
      external: [
        'electron',
        // The PTY library loads a prebuilt native binary from its own package at run time, so
        // it cannot be bundled: it stays a `require` and ships in node_modules.
        '@lydell/node-pty',
        ...builtinModules,
        ...builtinModules.map((m) => `node:${m}`),
      ],
    },
  },
})
