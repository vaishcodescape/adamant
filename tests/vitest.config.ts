import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { type Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const rootDir = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const desktopRoot = `${rootDir}/apps/desktop`
const requireDesktop = createRequire(`${desktopRoot}/package.json`)
const reactDir = dirname(requireDesktop.resolve('react/package.json'))
const reactDomDir = dirname(requireDesktop.resolve('react-dom/package.json'))

/** Resolves desktop workspace dependencies (React Query, Router, Radix, etc.) for tests/gui imports. */
function desktopDepsFallbackPlugin(): Plugin {
  const virtualImporter = `${desktopRoot}/src/renderer/main.tsx`
  return {
    name: 'adamant-desktop-deps-fallback',
    async resolveId(source, importer, options) {
      if (
        !importer ||
        source.startsWith('.') ||
        source.startsWith('/') ||
        source.startsWith('@/') ||
        source.startsWith('\0') ||
        source.startsWith('node:')
      ) {
        return null
      }
      if (!importer.replace(/\\/g, '/').includes('/tests/gui/')) return null
      const direct = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (direct) return direct
      return this.resolve(source, virtualImporter, { ...options, skipSelf: true })
    },
  }
}

export default defineConfig({
  root: rootDir,
  plugins: [desktopDepsFallbackPlugin(), react()],
  resolve: {
    alias: [
      { find: '@', replacement: `${desktopRoot}/src/renderer` },
      { find: /^@adamant\/contract$/, replacement: `${rootDir}/packages/contract/src/index.ts` },
      {
        find: /^@adamant\/contract\/(.+)$/,
        replacement: `${rootDir}/packages/contract/src/$1.ts`,
      },
      {
        find: /^@adamant\/desktop-contract$/,
        replacement: `${rootDir}/packages/desktop-contract/src/index.ts`,
      },
      { find: 'react', replacement: reactDir },
      { find: 'react-dom', replacement: reactDomDir },
    ],
    dedupe: ['react', 'react-dom'],
  },
  test: {
    environment: 'jsdom',
    globals: false,
    testTimeout: 15_000,
    maxWorkers: 4,
    include: ['tests/gui/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/gui/setup.ts'],
    css: false,
    reporters: ['default', 'junit'],
    outputFile: {
      junit: 'reports/junit/gui-tests.xml',
    },
    coverage: {
      provider: 'v8',
      include: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
      exclude: [
        '**/*.d.ts',
        'apps/desktop/src/renderer/routeTree.gen.ts',
        'apps/desktop/src/renderer/main.tsx',
        'apps/desktop/src/renderer/assets/**',
        'apps/desktop/src/renderer/styles/**',
      ],
      reportsDirectory: 'reports/coverage/gui',
      reporter: ['text', 'html', 'lcov', 'json-summary'],
    },
  },
})
