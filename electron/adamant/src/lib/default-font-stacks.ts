/**
 * Default font stacks mirrored from `--adamant-font-ui` / `--adamant-font-mono`
 * in `index.css`. A user-chosen font override is prepended ahead of these so a
 * missing or misdetected font still degrades to the same defaults the
 * stylesheet ships with. Keep these in sync with `index.css` if those
 * defaults ever change.
 */
export const DEFAULT_UI_FONT_STACK =
  '"Figtree Variable", "Figtree", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'

export const DEFAULT_MONO_FONT_STACK =
  '"SFMono-Regular", "SF Mono", "Cascadia Code", "Roboto Mono", ui-monospace, monospace'

/**
 * The terminal's stack: the code stack, with the icon fonts shell prompts draw from (Powerline
 * arrows, git and folder glyphs) placed ahead of the generic families. None of the base fonts
 * has those glyphs, and the browser takes each missing glyph from the next installed family
 * that has it, so a user with any of these installed sees their prompt as their own terminal
 * draws it, and a user with none sees no change. Installed fonts only: nothing is downloaded.
 */
export const DEFAULT_TERMINAL_FONT_STACK = DEFAULT_MONO_FONT_STACK.replace(
  'ui-monospace',
  [
    '"Symbols Nerd Font Mono"',
    '"Symbols Nerd Font"',
    '"MesloLGS NF"',
    '"MesloLGS Nerd Font Mono"',
    '"FiraCode Nerd Font Mono"',
    '"JetBrainsMono Nerd Font Mono"',
    '"Hack Nerd Font Mono"',
    '"CaskaydiaCove Nerd Font Mono"',
    '"Agave Nerd Font Mono"',
    'ui-monospace',
  ].join(', '),
)

export function quoteFontFamily(name: string): string {
  // Escape backslashes before quotes so a family name containing either stays a
  // well-formed CSS string (a trailing `\` would otherwise escape the closing quote).
  return `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * Builds a CSS `font-family` value: the chosen font name (quoted) followed by
 * the fallback stack, or just the fallback stack when nothing is chosen.
 */
export function buildFontFamilyValue(chosen: string | null, defaultStack: string): string {
  return chosen === null ? defaultStack : `${quoteFontFamily(chosen)}, ${defaultStack}`
}
