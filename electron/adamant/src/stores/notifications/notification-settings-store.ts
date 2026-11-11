import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import {
  DEFAULT_HEAL_NOTIFICATION_SWITCHES,
  EMPTY_ANNOUNCED_HEALS,
  readAnnouncedHeals,
  readHealNotificationSwitches,
  type AnnouncedHeals,
  type HealNotificationKind,
  type HealNotificationSwitches,
} from '@/lib/notifications/heal-notifications'

/**
 * Settings ▸ Notifications, and the record that keeps one heal state from being announced
 * twice. They share a store because they are saved together: a notification that was raised (or
 * passed over) must stay recorded across a restart just as the switches do.
 */
interface NotificationSettingsState {
  /** Which kinds of heal change raise an operating-system notification. */
  readonly switches: HealNotificationSwitches
  /** On: only while the window is not in front. Off: also while it is being used. */
  readonly onlyInBackground: boolean
  /** Written by the watcher; no setting shows it. */
  readonly record: AnnouncedHeals
  readonly setKindEnabled: (kind: HealNotificationKind, enabled: boolean) => void
  readonly setOnlyInBackground: (value: boolean) => void
  readonly setRecord: (record: AnnouncedHeals) => void
}

type PersistedNotificationSettings = Pick<
  NotificationSettingsState,
  'switches' | 'onlyInBackground' | 'record'
>

/** The saved file is the user's to edit, so every field is read back rather than trusted. */
function readPersisted(persistedState: unknown): PersistedNotificationSettings {
  const saved: Record<string, unknown> =
    typeof persistedState === 'object' && persistedState !== null
      ? (persistedState as Record<string, unknown>)
      : {}
  return {
    switches: readHealNotificationSwitches(saved.switches),
    onlyInBackground: saved.onlyInBackground !== false,
    record: readAnnouncedHeals(saved.record),
  }
}

export const useNotificationSettingsStore = create<NotificationSettingsState>()(
  persist(
    (set, get) => ({
      switches: DEFAULT_HEAL_NOTIFICATION_SWITCHES,
      onlyInBackground: true,
      record: EMPTY_ANNOUNCED_HEALS,
      setKindEnabled: (kind, enabled) => {
        const { switches } = get()
        if (switches[kind] !== enabled) set({ switches: { ...switches, [kind]: enabled } })
      },
      setOnlyInBackground: (value) => {
        if (get().onlyInBackground !== value) set({ onlyInBackground: value })
      },
      setRecord: (record) => {
        if (get().record !== record) set({ record })
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.notifications)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state): PersistedNotificationSettings => ({
        switches: state.switches,
        onlyInBackground: state.onlyInBackground,
        record: state.record,
      }),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...readPersisted(persistedState),
      }),
    },
  ),
)
