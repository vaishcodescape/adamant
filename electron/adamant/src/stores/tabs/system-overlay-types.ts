// Ported from traycer clients/gui-app/src/stores/tabs/system-overlay-types.ts (MIT). The rule
// draft and host scope options belonged to Traycer's permissions and host settings (dropped).
import { type SettingsSectionId } from '@/lib/settings-sections'

export type SystemOverlayKind = 'history' | 'settings'

export type SystemModalKind = SystemOverlayKind

export interface SystemModalActive {
  readonly kind: SystemOverlayKind
  readonly section: SettingsSectionId | null
}

export interface OpenSettingsModalOpts {
  readonly section: SettingsSectionId | null
  readonly resetToGeneral: boolean
  /** A tab inside the section, for sections that have them. */
  readonly tab: string | null
}
