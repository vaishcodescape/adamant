import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      'release/**',
      'node_modules/**',
      'apps/desktop/src/renderer/routeTree.gen.ts',
    ],
  },

  js.configs.recommended,
  tseslint.configs.recommended,

  // Main, preload and the server run in Node/Electron.
  {
    files: [
      'apps/desktop/src/main/**/*.ts',
      'apps/desktop/src/preload/**/*.ts',
      'server/**/*.ts',
      'tests/**/*.ts',
      'scripts/**/*.mjs',
      '**/vite.config.mts',
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // The renderer is a browser document.
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    extends: [reactHooks.configs.flat['recommended-latest'], reactRefresh.configs.vite],
    rules: {
      // The renderer's modules keep a component beside its variants, context and helpers (the
      // shadcn layout). Fast refresh reloads those files
      // instead of hot-swapping them, which is the only cost.
      'react-refresh/only-export-components': 'off',
    },
  },

  {
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // AGENTS.md: noUncheckedIndexedAccess is not to be silenced with `!`.
      // `recommended` already rejects `any` and `@ts-ignore`; this closes the third hole.
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
)
