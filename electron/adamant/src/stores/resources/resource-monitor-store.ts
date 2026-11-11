import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import { isResourceSortOption, type ResourceSortOption } from '@/lib/resources/resource-processes'

interface ResourceMonitorStoreState {
  /**
   * How the panel's rows are ordered. Persisted because the popover unmounts on every close, so
   * an ordering held by the panel would last exactly one viewing.
   */
  readonly sortOption: ResourceSortOption
  readonly setSortOption: (sortOption: ResourceSortOption) => void
}

const DEFAULT_SORT_OPTION: ResourceSortOption = 'memory'

/** An unrecognised saved value falls back to the default rather than reaching a comparator. */
function persistedSortOption(persistedState: unknown): ResourceSortOption {
  if (typeof persistedState !== 'object' || persistedState === null) return DEFAULT_SORT_OPTION
  if (!('sortOption' in persistedState)) return DEFAULT_SORT_OPTION
  const sortOption = persistedState.sortOption
  if (typeof sortOption !== 'string' || !isResourceSortOption(sortOption)) {
    return DEFAULT_SORT_OPTION
  }
  return sortOption
}

export const useResourceMonitorStore = create<ResourceMonitorStoreState>()(
  persist(
    (set, get) => ({
      sortOption: DEFAULT_SORT_OPTION,
      setSortOption: (sortOption) => {
        if (get().sortOption === sortOption) return
        set({ sortOption })
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.resourceMonitor)),
      storage: createJSONStorage(() => localSettingsStorage),
      merge: (persistedState, currentState) => ({
        ...currentState,
        sortOption: persistedSortOption(persistedState),
      }),
      partialize: (state) => ({ sortOption: state.sortOption }),
    },
  ),
)

interface ResourceMonitorOpenState {
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  readonly toggle: () => void
}

/** Whether the panel is showing. Not persisted: a relaunch starts with it closed. */
export const useResourceMonitorOpenStore = create<ResourceMonitorOpenState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((state) => ({ open: !state.open })),
}))
