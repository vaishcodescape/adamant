// Ported from traycer clients/gui-app/src/lib/settings-navigation.ts (MIT). The layout-landing
// helpers are gone with the layout editor (dropped).
import { type SettingsSectionId } from '@/lib/settings-sections'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'
import { settingsSectionPath } from '@/stores/tabs/kinds/settings'
import { useTabsStore } from '@/stores/tabs/store'

/**
 * Open the given settings section regardless of which surface is hosting
 * settings at the moment.
 *
 *   - If the overlay is open, swap sections in-place via the modal API.
 *   - Otherwise open settings through the modal API (which focuses the
 *     existing strip tab at the requested section when one exists, or
 *     opens the overlay otherwise).
 *
 * Returns `false` when the modal API isn't published yet; callers may
 * choose to fall back to a router navigate or no-op.
 */
export function navigateToSettingsSection(sectionId: SettingsSectionId): boolean {
  const api = getSystemTabModalApi()
  if (api === null) return false
  if (api.isOverlayActive('settings')) {
    api.setSection(sectionId)
    return true
  }
  api.openSettings({ section: sectionId, resetToGeneral: false, tab: null })
  return true
}

/** Closes whichever system overlay (settings / history) is open, if any. */
export function closeSystemOverlay(): void {
  const api = getSystemTabModalApi()
  if (api === null || api.active === null) return
  api.close()
}

/**
 * Records the section a routed Settings tab is showing, so the tab reopens
 * there. Store-only: it never navigates.
 */
export function rememberSettingsTabSection(sectionId: SettingsSectionId): void {
  useTabsStore.getState().rememberSystemTabPath('settings', settingsSectionPath(sectionId))
}
