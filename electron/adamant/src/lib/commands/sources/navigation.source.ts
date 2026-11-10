// Ported from traycer clients/gui-app/src/lib/commands/sources/navigation.source.ts (MIT). Tasks and
// the dev artifact proof belonged to dropped features. Adamant navigates Home, History, each
// settings section, and the tabs already open in the strip.
/**
 * Root:
 *   - Home, when the Home tab is on and we are not already there
 *   - History
 *   - each open heal or repository tab, except the one showing
 *   - Settings (sub-page; the row shows the live `app.settings.open` chord)
 *
 * Settings sub-page: one row per section (`visibleSettingsSections`), with the
 * current section filtered out on `/settings/<id>`.
 */
import { useMemo } from 'react'
import { type ChordString } from '@/lib/keybindings/chord'
import { HISTORY_ROUTE, LANDING_ROUTE } from '@/lib/routes'
import {
  visibleSettingsSections,
  SETTINGS_SECTION_GROUPS,
  type SettingsSection,
  type SettingsSectionGroupId,
} from '@/lib/settings-sections'
import { withSubpageLabels } from '@/lib/commands/sub-page-keywords'
import {
  type CommandContext,
  type CommandItem,
  type CommandSubpage,
  type ReactCommandSource,
} from '@/lib/commands/types'
import { useKeybindingStore } from '@/stores/settings/keybinding-store'
import { useLayoutStore } from '@/stores/layout/layout-store'
import { tabResolveIntent } from '@/stores/tabs/registry'
import { useHeaderTabs } from '@/stores/tabs/use-header-tabs'

export const navigationSource: ReactCommandSource = {
  id: 'navigation',
  useItems: (ctx: CommandContext) => {
    const settingsChord = useKeybindingStore((state) => state.bindings['app.settings.open'] ?? null)
    const homeEnabled = useLayoutStore((state) => state.values.homeTab.shown === 'shown')
    const tabs = useHeaderTabs()
    const sectionItems = SETTINGS_SUBPAGE.useItems(ctx)
    return useMemo<ReadonlyArray<CommandItem>>(() => {
      const items: Array<CommandItem> = []
      if (homeEnabled && ctx.pathname !== LANDING_ROUTE) items.push(HOME_ITEM)
      if (ctx.pathname !== HISTORY_ROUTE) items.push(HISTORY_ITEM)
      for (const tab of tabs) {
        if (tab.kind !== 'heal' && tab.kind !== 'repository') continue
        if (tab.route === ctx.pathname) continue
        items.push(
          openTabItem(tab.id, tab.name, tab.kind, () =>
            ctx.router.navigateToTabIntent(tabResolveIntent(tab)),
          ),
        )
      }
      items.push(buildSettingsEntryItem(settingsChord, sectionItems))
      return items
    }, [ctx, homeEnabled, settingsChord, sectionItems, tabs])
  },
}

const HOME_ITEM: CommandItem = {
  id: 'nav:home',
  label: 'Home',
  description: null,
  keywords: ['home', 'start'],
  group: 'navigation',
  scope: 'actions',
  shortcut: null,
  actionId: null,
  run: (ctx) => ctx.router.navigateHome(),
  subpage: null,
}

const HISTORY_ITEM: CommandItem = {
  id: 'nav:history',
  label: 'History',
  description: 'All heals.',
  keywords: ['history', 'heals', 'runs'],
  group: 'navigation',
  scope: 'actions',
  shortcut: null,
  actionId: null,
  run: (ctx) => ctx.router.navigateToHistory(),
  subpage: null,
}

function openTabItem(
  id: string,
  name: string,
  kind: 'heal' | 'repository',
  run: CommandItem['run'],
): CommandItem {
  return {
    id: `nav:tab:${id}`,
    label: name,
    description: null,
    keywords: ['tab', kind, name.toLowerCase()],
    group: 'navigation',
    scope: 'actions',
    shortcut: null,
    actionId: null,
    hint: kind === 'heal' ? 'Open tab' : 'Repository tab',
    run,
    subpage: null,
  }
}

const SETTINGS_SUBPAGE: CommandSubpage = {
  id: 'nav:settings',
  title: 'Open settings',
  useItems: (ctx: CommandContext) =>
    useMemo<ReadonlyArray<CommandItem>>(
      () =>
        visibleSettingsSections().flatMap((section) =>
          ctx.pathname !== `/settings/${section.id}` ? [buildSectionItem(section)] : [],
        ),
      [ctx.pathname],
    ),
}

function buildSettingsEntryItem(
  shortcut: ChordString | null,
  sectionItems: ReadonlyArray<CommandItem>,
): CommandItem {
  return {
    id: 'nav:settings',
    label: 'Settings',
    description: null,
    keywords: withSubpageLabels(['settings', 'preferences', 'config'], [sectionItems]),
    group: 'navigation',
    scope: 'actions',
    // The row opens the section picker. The chord still jumps straight to
    // Settings via `app.settings.open`, and is shown here so it stays visible.
    shortcut,
    actionId: null,
    subpage: SETTINGS_SUBPAGE,
    run: () => undefined,
  }
}

function buildSectionItem(section: SettingsSection): CommandItem {
  const group = groupLabel(section.group)
  return {
    id: `nav:settings/${section.id}`,
    label: section.label,
    description: null,
    keywords: [
      'settings',
      section.label.toLowerCase(),
      section.id,
      ...section.id.split('-'),
      ...(group === undefined ? [] : [group.toLowerCase()]),
    ],
    group: 'navigation',
    scope: 'actions',
    shortcut: null,
    actionId: null,
    ...(group === undefined ? {} : { statusBadge: group }),
    run: (ctx) => ctx.router.navigateSettingsSection(section.id),
    subpage: null,
  }
}

function groupLabel(group: SettingsSectionGroupId): string | undefined {
  return SETTINGS_SECTION_GROUPS.find((entry) => entry.id === group)?.label
}
