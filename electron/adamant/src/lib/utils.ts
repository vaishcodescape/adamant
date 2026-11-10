// Ported from traycer clients/gui-app/src/lib/utils.ts (MIT). Traycer compiles its conflict
// tables with the `cn` package (cn.config.mjs → cn-tables.ts); Adamant registers the same custom
// groups with tailwind-merge, so `text-ui-sm` and the safe-area tokens conflict the same way.
import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The app's custom `--text-*` typography tokens (index.css). Without this, the
// merger cannot classify `text-ui-sm` & friends, falls back to treating them as
// text COLORS, and silently drops them whenever a real color joins the merge.
const CUSTOM_FONT_SIZE_TOKENS = [
  'badge',
  'code',
  'code-sm',
  'code-xs',
  'display',
  'micro',
  'overline',
  'title-lg',
  'title-md',
  'title-sm',
  'title-xs',
  'ui',
  'ui-base',
  'ui-lg',
  'ui-md',
  'ui-sm',
  'ui-xs',
]

// The safe-area spacing tokens (index.css). Unregistered they never conflict, so
// `h-safe-dvh` would not displace an `h-full` earlier in the same merge.
const SAFE_AREA_SPACING_TOKENS = [
  'safe-top',
  'safe-right',
  'safe-bottom',
  'safe-left',
  'safe-top-gutter',
  'safe-right-gutter',
  'safe-bottom-gutter',
  'safe-left-gutter',
]
const SAFE_AREA_HEIGHT_TOKENS = ['safe-dvh', 'safe-svh']
const SAFE_AREA_WIDTH_TOKENS = ['safe-dvw']
const SAFE_AREA_INSET_TOKENS = [...SAFE_AREA_SPACING_TOKENS, 'safe-center-x', 'safe-center-y']

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: CUSTOM_FONT_SIZE_TOKENS }],
      p: [{ p: SAFE_AREA_SPACING_TOKENS }],
      px: [{ px: SAFE_AREA_SPACING_TOKENS }],
      py: [{ py: SAFE_AREA_SPACING_TOKENS }],
      pt: [{ pt: SAFE_AREA_SPACING_TOKENS }],
      pr: [{ pr: SAFE_AREA_SPACING_TOKENS }],
      pb: [{ pb: SAFE_AREA_SPACING_TOKENS }],
      pl: [{ pl: SAFE_AREA_SPACING_TOKENS }],
      m: [{ m: SAFE_AREA_SPACING_TOKENS }],
      mx: [{ mx: SAFE_AREA_SPACING_TOKENS }],
      my: [{ my: SAFE_AREA_SPACING_TOKENS }],
      mt: [{ mt: SAFE_AREA_SPACING_TOKENS }],
      mr: [{ mr: SAFE_AREA_SPACING_TOKENS }],
      mb: [{ mb: SAFE_AREA_SPACING_TOKENS }],
      ml: [{ ml: SAFE_AREA_SPACING_TOKENS }],
      h: [{ h: SAFE_AREA_HEIGHT_TOKENS }],
      'min-h': [{ 'min-h': SAFE_AREA_HEIGHT_TOKENS }],
      'max-h': [{ 'max-h': SAFE_AREA_HEIGHT_TOKENS }],
      w: [{ w: SAFE_AREA_WIDTH_TOKENS }],
      'min-w': [{ 'min-w': SAFE_AREA_WIDTH_TOKENS }],
      'max-w': [{ 'max-w': SAFE_AREA_WIDTH_TOKENS }],
      inset: [{ inset: SAFE_AREA_INSET_TOKENS }],
      'inset-x': [{ 'inset-x': SAFE_AREA_INSET_TOKENS }],
      'inset-y': [{ 'inset-y': SAFE_AREA_INSET_TOKENS }],
      top: [{ top: SAFE_AREA_INSET_TOKENS }],
      right: [{ right: SAFE_AREA_INSET_TOKENS }],
      bottom: [{ bottom: SAFE_AREA_INSET_TOKENS }],
      left: [{ left: SAFE_AREA_INSET_TOKENS }],
    },
  },
})

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

export { type ClassValue }

export { formatSingleLine, type FormatSingleLineOptions } from '@/lib/text/format-single-line'
