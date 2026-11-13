import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // Assets are loaded over file:// from the packaged app, so URLs must be relative.
  base: './',
  plugins: [
    // Before the React plugin, so generated route code is what React transforms.
    tanstackRouter({
      target: 'react',
      routesDirectory: 'src/renderer/routes',
      generatedRouteTree: 'src/renderer/routeTree.gen.ts',
      autoCodeSplitting: true,
    }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@adamant/desktop-contract': fileURLToPath(
        new URL('../../packages/desktop-contract/src/index.ts', import.meta.url),
      ),
      '@': fileURLToPath(new URL('src/renderer', import.meta.url)),
    },
  },
  server: {
    port: 5273,
    strictPort: true,
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    target: 'chrome140',
    sourcemap: true,
    // The CSP allows fonts from 'self' only, so a font inlined as a data: URI
    // would be blocked. Every other asset keeps Vite's default threshold.
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
  },
})
