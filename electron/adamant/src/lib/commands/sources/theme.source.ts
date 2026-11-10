// Ported from traycer clients/gui-app/src/lib/commands/sources/theme.source.ts (MIT). Traycer's
// page is Light / Dark / System. Adamant adds the preset list on a second page, because the
// Appearance editor's presets are the same set and the palette should be able to reach them.
/**
 * Root: "Change theme" (Light / Dark / System) and "Change theme preset".
 * Both sit behind a sub-page so the root list stays short.
 */
import { useSettingsStore, type ThemeMode } from '@/stores/settings/settings-store'
import { THEME_PRESETS, type ThemePreset } from '@/lib/theme-presets'
import { withSubpageLabels } from '@/lib/commands/sub-page-keywords'
import { type CommandItem, type CommandSource, type CommandSubpage } from '@/lib/commands/types'

interface ThemeOption {
  readonly mode: ThemeMode
  readonly label: string
  readonly keywords: ReadonlyArray<string>
}

const THEME_OPTIONS: ReadonlyArray<ThemeOption> = [
  { mode: 'light', label: 'Light', keywords: ['theme', 'light'] },
  { mode: 'dark', label: 'Dark', keywords: ['theme', 'dark'] },
  { mode: 'system', label: 'System', keywords: ['theme', 'auto', 'system'] },
]

function modeItem(option: ThemeOption): CommandItem {
  return {
    id: `theme:${option.mode}`,
    label: option.label,
    description: null,
    keywords: option.keywords,
    group: 'theme',
    scope: 'actions',
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => {
      useSettingsStore.getState().setTheme(option.mode)
    },
  }
}

function presetItem(preset: { readonly id: ThemePreset; readonly label: string }): CommandItem {
  return {
    id: `theme:preset:${preset.id}`,
    label: preset.label,
    description: null,
    keywords: ['theme', 'preset', preset.label.toLowerCase(), preset.id],
    group: 'theme',
    scope: 'actions',
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => {
      useSettingsStore.getState().setThemePreset(preset.id)
    },
  }
}

const MODE_ITEMS: ReadonlyArray<CommandItem> = THEME_OPTIONS.map(modeItem)
const PRESET_ITEMS: ReadonlyArray<CommandItem> = THEME_PRESETS.map(presetItem)

const MODE_SUBPAGE: CommandSubpage = {
  id: 'theme:pick',
  title: 'Change theme',
  useItems: () => MODE_ITEMS,
}

const PRESET_SUBPAGE: CommandSubpage = {
  id: 'theme:preset',
  title: 'Change theme preset',
  useItems: () => PRESET_ITEMS,
}

const ROOT_ITEMS: ReadonlyArray<CommandItem> = [
  {
    id: 'theme:change',
    label: 'Change theme',
    description: null,
    keywords: withSubpageLabels(['theme', 'appearance', 'mode'], [MODE_ITEMS]),
    group: 'theme',
    scope: 'actions',
    shortcut: null,
    actionId: null,
    subpage: MODE_SUBPAGE,
    run: () => undefined,
  },
  {
    id: 'theme:change-preset',
    label: 'Change theme preset',
    description: null,
    keywords: withSubpageLabels(['theme', 'preset', 'colour', 'color'], [PRESET_ITEMS]),
    group: 'theme',
    scope: 'actions',
    shortcut: null,
    actionId: null,
    subpage: PRESET_SUBPAGE,
    run: () => undefined,
  },
]

export const themeSource: CommandSource = {
  id: 'theme',
  getItems: (): ReadonlyArray<CommandItem> => ROOT_ITEMS,
}
