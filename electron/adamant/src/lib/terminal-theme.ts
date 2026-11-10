// Ported from traycer clients/gui-app/src/lib/terminal-theme.ts (MIT)
import { useMemo } from 'react'
import { formatRgb, oklch, parse } from 'culori'
import { useResolvedTheme } from '@/providers/use-resolved-theme'
import { useThemeRevision } from '@/providers/use-theme-revision'
import { readCssVar, resolveCssColor, rgbify } from '@/lib/css-color'

/** The slice of xterm's theme the terminal tile will take. xterm itself arrives with the terminal (P2c). */
export interface ITheme {
  readonly foreground?: string
  readonly background?: string
  readonly cursor?: string
  readonly cursorAccent?: string
  readonly selectionBackground?: string
  readonly scrollbarSliderBackground?: string
  readonly scrollbarSliderHoverBackground?: string
  readonly scrollbarSliderActiveBackground?: string
  readonly overviewRulerBorder?: string
  readonly black?: string
  readonly red?: string
  readonly green?: string
  readonly yellow?: string
  readonly blue?: string
  readonly magenta?: string
  readonly cyan?: string
  readonly white?: string
  readonly brightBlack?: string
  readonly brightRed?: string
  readonly brightGreen?: string
  readonly brightYellow?: string
  readonly brightBlue?: string
  readonly brightMagenta?: string
  readonly brightCyan?: string
  readonly brightWhite?: string
}

const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const
type AnsiName = (typeof ANSI_NAMES)[number]
function shiftLightness(value: string, delta: number): string {
  const parsed = parse(value)
  if (parsed === undefined) return value
  const inOklch = oklch(parsed)
  const next = {
    ...inOklch,
    l: Math.max(0, Math.min(1, inOklch.l + delta)),
  }
  const formatted = formatRgb(next)
  return formatted.length > 0 ? formatted : value
}

/**
 * Restate an already-resolved color at `alpha`. Mirrors what the stylesheets
 * express as `color-mix(in oklch, <token> N%, transparent)`, for the consumers
 * that paint outside the CSS cascade.
 */
function withAlpha(color: string, alpha: number): string {
  const parsed = parse(color)
  if (parsed === undefined) return color
  const formatted = formatRgb({ ...parsed, alpha })
  return formatted.length > 0 ? formatted : color
}
function buildTerminalTheme(
  doc: Document,
  // The colours are read from the cascade. These arguments exist so a theme change
  // rebuilds the memo: nothing in the stylesheet read names the preset that caused it.
  _resolvedTheme: string,
  _themePreset: string,
  _themeRevision: number,
): ITheme {
  const foreground = resolveCssColor(
    doc,
    '--term-foreground',
    resolveCssColor(doc, '--canvas-foreground', '#000000'),
  )
  const background = resolveCssColor(
    doc,
    '--term-background',
    resolveCssColor(doc, '--canvas', '#ffffff'),
  )
  const primary = resolveCssColor(doc, '--primary', '#3b82f6')
  // xterm 6 draws its own scrollbar (a VS Code-derived slider div), so it never
  // sees the app-wide `::-webkit-scrollbar` theme in index.css and would keep
  // its default `foreground @ 20%` slider. Feed it the same `--muted-foreground`
  // steps that theme uses so a terminal tile and a chat pane sitting side by
  // side read as one scrollbar.
  const scrollbarSlider = resolveCssColor(doc, '--muted-foreground', foreground)

  const normals = {} as Record<AnsiName, string>
  for (const name of ANSI_NAMES) {
    normals[name] = resolveCssColor(doc, `--term-ansi-${name}`, foreground)
  }

  // Brights always synthesize *lighter*, in light mode too. "Bright" is an
  // absolute lightness promise, not an emphasis direction: a dark-assuming TUI
  // paints bright-white on ANSI black, and a darker-shifted bright-white in a
  // light palette lands on black itself (see the light-palette invariant in
  // themes/builtin-palettes.ts).
  const brightDelta = 0.08
  const brights = {} as Record<AnsiName, string>
  for (const name of ANSI_NAMES) {
    const raw = readCssVar(doc, `--term-ansi-bright-${name}`)
    brights[name] = raw.length > 0 ? rgbify(raw) : shiftLightness(normals[name], brightDelta)
  }

  return {
    foreground,
    background,
    cursor: resolveCssColor(doc, '--term-cursor', foreground),
    cursorAccent: background,
    selectionBackground: resolveCssColor(doc, '--term-selection', withAlpha(primary, 0.3)),
    scrollbarSliderBackground: withAlpha(scrollbarSlider, 0.35),
    scrollbarSliderHoverBackground: withAlpha(scrollbarSlider, 0.6),
    scrollbarSliderActiveBackground: withAlpha(scrollbarSlider, 0.75),
    // Setting `scrollbar.width` is what enables xterm's overview ruler, and the
    // ruler unconditionally strokes a full-height 1px outline down its own left
    // edge. We want the ruler (find-match marks) but not a hairline rule
    // dividing every terminal from its scrollbar, so paint that outline away.
    overviewRulerBorder: 'transparent',
    black: normals.black,
    red: normals.red,
    green: normals.green,
    yellow: normals.yellow,
    blue: normals.blue,
    magenta: normals.magenta,
    cyan: normals.cyan,
    white: normals.white,
    brightBlack: brights.black,
    brightRed: brights.red,
    brightGreen: brights.green,
    brightYellow: brights.yellow,
    brightBlue: brights.blue,
    brightMagenta: brights.magenta,
    brightCyan: brights.cyan,
    brightWhite: brights.white,
  }
}

/**
 * React-side entry point. Re-builds the ITheme whenever the resolved
 * light/dark mode or the active preset changes. The build itself is
 * synchronous, so a component can safely use the returned ITheme inside
 * `new Terminal({ theme })` on its mount effect - avoiding the
 * mount-then-effect flash of default colors.
 */
export function useTerminalTheme(): ITheme {
  const themeRevision = useThemeRevision()
  const { resolvedTheme, themePreset } = useResolvedTheme()
  return useMemo(
    () => buildTerminalTheme(document, resolvedTheme, themePreset, themeRevision),
    [resolvedTheme, themePreset, themeRevision],
  )
}
