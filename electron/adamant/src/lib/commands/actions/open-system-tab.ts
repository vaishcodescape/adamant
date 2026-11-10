// Ported from traycer clients/gui-app/src/lib/commands/actions/open-system-tab.ts (MIT).
import { historyTabIntent, settingsTabIntent, type TabNavigationIntent } from '@/lib/tab-navigation'
import { type SettingsSectionId } from '@/lib/settings-sections'
import { useTabsStore } from '@/stores/tabs/store'
import { defaultHistoryTabName, historyDefaultPath } from '@/stores/tabs/kinds/history'
import {
  defaultSettingsTabName,
  normalizeSettingsPath,
  settingsDefaultPath,
  settingsSectionFromPath,
  settingsSectionPath,
} from '@/stores/tabs/kinds/settings'

export function resolveHistoryTabIntent(): Extract<TabNavigationIntent, { kind: 'history' }> {
  return historyTabIntent()
}

export function ensureHistoryTab(): TabNavigationIntent {
  const store = useTabsStore.getState()
  const target = store.systemTabs.history?.lastPath ?? historyDefaultPath()
  store.openSystemTab({ kind: 'history', name: defaultHistoryTabName(), lastPath: target })
  return resolveHistoryTabIntent()
}

export interface OpenSettingsOpts {
  readonly subSection: SettingsSectionId | null
  readonly resetToGeneral: boolean
}

export function resolveSettingsTabIntent(
  opts: OpenSettingsOpts,
): Extract<TabNavigationIntent, { kind: 'settings' }> {
  const existing = useTabsStore.getState().systemTabs.settings
  const target = resolveSettingsTarget(opts, normalizeSettingsPath(existing?.lastPath ?? null))
  return settingsTabIntent(settingsSectionFromPath(target))
}

export function ensureSettingsTab(opts: OpenSettingsOpts): TabNavigationIntent {
  const intent = resolveSettingsTabIntent(opts)
  useTabsStore.getState().openSystemTab({
    kind: 'settings',
    name: defaultSettingsTabName(),
    lastPath: settingsSectionPath(intent.section),
  })
  return intent
}

function resolveSettingsTarget(opts: OpenSettingsOpts, rememberedPath: string | null): string {
  if (opts.subSection !== null) return settingsSectionPath(opts.subSection)
  if (opts.resetToGeneral) return settingsDefaultPath()
  if (rememberedPath !== null) return rememberedPath
  return settingsDefaultPath()
}
