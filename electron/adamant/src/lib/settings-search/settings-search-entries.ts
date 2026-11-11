// The settings search index, assembled from every section's definitions.
import { ACCOUNT } from '@/components/settings/panels/account-settings.definitions'
import { APP_DIAGNOSTICS } from '@/components/settings/panels/app-diagnostics-settings.definitions'
import { APPEARANCE } from '@/components/settings/panels/appearance-settings.definitions'
import { CONNECTION } from '@/components/settings/panels/connection-settings.definitions'
import { GENERAL } from '@/components/settings/panels/general-settings.definitions'
import { KEYBINDINGS } from '@/components/settings/panels/keybindings-settings.definitions'
import { LAYOUT } from '@/components/settings/panels/layout-settings.definitions'
import { HEALING } from '@/components/settings/panels/healing-settings.definitions'
import { MERGE_MODE } from '@/components/settings/panels/merge-mode-settings.definitions'
import { NOTIFICATIONS } from '@/components/settings/panels/notifications-settings.definitions'
import { PROVIDERS } from '@/components/settings/panels/providers-settings.definitions'
import { REPOSITORIES } from '@/components/settings/panels/repositories-settings.definitions'
import { SHELL } from '@/components/settings/panels/shell-settings.definitions'
import { WORKTREES } from '@/components/settings/panels/worktrees-settings.definitions'
import {
  assembleSettingsSearchEntries,
  type AnySettingsSectionCollection,
  type SettingsSearchEntry,
} from '@/lib/settings-search/settings-definitions'

/**
 * Every section's collection, in the order the sidebar lists them.
 *
 * The order is not cosmetic: it is the final tie-breaker when two entries of
 * the same kind score identically, so it should match the order a user reads
 * the rail in.
 */
export const SETTINGS_SEARCH_COLLECTIONS: ReadonlyArray<AnySettingsSectionCollection> = [
  GENERAL,
  APPEARANCE,
  KEYBINDINGS,
  LAYOUT,
  APP_DIAGNOSTICS,
  ACCOUNT,
  CONNECTION,
  REPOSITORIES,
  MERGE_MODE,
  HEALING,
  PROVIDERS,
  SHELL,
  WORKTREES,
  NOTIFICATIONS,
]

export const SETTINGS_SEARCH_ENTRIES: ReadonlyArray<SettingsSearchEntry> =
  assembleSettingsSearchEntries(SETTINGS_SEARCH_COLLECTIONS)
