import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { PROVIDER_IDS, type ProviderId } from '@adamant/desktop-contract'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'

/** The popover's rail: every provider at once, or one of them in full. */
export type UsageTab = 'overview' | ProviderId

interface UsageState {
  /** Providers the status bar leaves out. The popover lists every provider regardless. */
  readonly hiddenProviderIds: readonly ProviderId[]
  /** Persisted because the popover unmounts on close, and reopening should land where it was. */
  readonly activeTab: UsageTab
  readonly setProviderHidden: (id: ProviderId, hidden: boolean) => void
  readonly setActiveTab: (tab: UsageTab) => void
}

function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value)
}

/** The saved file can hold anything; only known provider ids and tabs come back out of it. */
function persistedUsage(
  persistedState: unknown,
): Pick<UsageState, 'hiddenProviderIds' | 'activeTab'> {
  const saved = typeof persistedState === 'object' && persistedState !== null ? persistedState : {}
  const hidden = 'hiddenProviderIds' in saved ? saved.hiddenProviderIds : []
  const tab = 'activeTab' in saved ? saved.activeTab : 'overview'
  return {
    hiddenProviderIds: PROVIDER_IDS.filter((id) => Array.isArray(hidden) && hidden.includes(id)),
    activeTab: isProviderId(tab) ? tab : 'overview',
  }
}

export const useUsageStore = create<UsageState>()(
  persist(
    (set, get) => ({
      hiddenProviderIds: [],
      activeTab: 'overview',
      setProviderHidden: (id, hidden) => {
        const current = get().hiddenProviderIds
        if (current.includes(id) === hidden) return
        set({
          // Kept in provider order, so the saved value does not depend on the order of clicks.
          hiddenProviderIds: PROVIDER_IDS.filter((candidate) =>
            candidate === id ? hidden : current.includes(candidate),
          ),
        })
      },
      setActiveTab: (activeTab) => {
        if (get().activeTab !== activeTab) set({ activeTab })
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.usage)),
      storage: createJSONStorage(() => localSettingsStorage),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...persistedUsage(persistedState),
      }),
      partialize: (state) => ({
        hiddenProviderIds: state.hiddenProviderIds,
        activeTab: state.activeTab,
      }),
    },
  ),
)

interface UsagePopoverState {
  /** The mounted triggers, in mount order: one per placement that shows the reading. */
  readonly anchors: readonly string[]
  /** The trigger whose popover is open, or null while it is closed. One at a time. */
  readonly openAnchor: string | null
  readonly registerAnchor: (id: string) => void
  readonly unregisterAnchor: (id: string) => void
  readonly setOpen: (id: string, open: boolean) => void
  /**
   * Closes the popover, or opens it on the trigger `pick` chooses from the mounted ones. The
   * choice is the caller's because it depends on which triggers are on screen.
   */
  readonly toggle: (pick: (anchors: readonly string[]) => string | null) => void
}

/** Whether the popover is showing, and where. Not persisted: a relaunch starts with it closed. */
export const useUsagePopoverStore = create<UsagePopoverState>((set) => ({
  anchors: [],
  openAnchor: null,
  registerAnchor: (id) =>
    set((state) => (state.anchors.includes(id) ? state : { anchors: [...state.anchors, id] })),
  unregisterAnchor: (id) =>
    set((state) => ({
      anchors: state.anchors.filter((anchor) => anchor !== id),
      openAnchor: state.openAnchor === id ? null : state.openAnchor,
    })),
  setOpen: (id, open) =>
    set((state) => {
      if (open) return state.openAnchor === id ? state : { openAnchor: id }
      // A close from a trigger that is not the open one must not close the one that is.
      return state.openAnchor === id ? { openAnchor: null } : state
    }),
  toggle: (pick) =>
    set((state) =>
      state.openAnchor !== null ? { openAnchor: null } : { openAnchor: pick(state.anchors) },
    ),
}))
