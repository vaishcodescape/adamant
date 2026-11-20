import { LOCAL_SETTINGS_KEYS, type LocalSettingsKey } from '@adamant/desktop-contract'

export const PERSIST_PREFIX = 'adamant'

export const STORE_KEYS = {
  settings: 'settings',
  themeLibrary: 'theme-library',
  keybinding: 'keybindings',
  sideTabStrip: 'side-tab-strip',
  layout: 'layout',
  tabs: 'tabs',
  titleBarDrag: 'title-bar-drag',
  commandPalette: 'command-palette',
  settingsSection: 'settings-section',
  healReads: 'heal-reads',
  hiddenHeals: 'hidden-heals',
  composer: 'composer',
  resourceMonitor: 'resource-monitor',
  usage: 'usage',
  healView: 'heal-view',
  workspace: 'workspace',
  workspaceView: 'workspace-view',
  terminal: 'terminal',
  browser: 'browser',
  notifications: 'notifications',
  providers: 'providers',
  performance: 'performance',
  onboarding: 'onboarding',
} as const

export type StoreKeyName = (typeof STORE_KEYS)[keyof typeof STORE_KEYS]

export const persistKey = (name: StoreKeyName): LocalSettingsKey => {
  const key = `${PERSIST_PREFIX}:${name}`
  const known = LOCAL_SETTINGS_KEYS.find((candidate) => candidate === key)
  if (known === undefined) throw new Error(`No local settings key for ${name}`)
  return known
}

export const recordMapStoragePrefix = (name: string): string => `${name}:records:`
