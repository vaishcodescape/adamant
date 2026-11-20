import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'

// Enough for every heal the Home list shows; an older id is a heal the API no longer lists.
export const MAX_HIDDEN_HEALS = 500

interface HiddenHealsState {
  /** Run ids the user cleared from the Home list, oldest first. */
  readonly hidden: ReadonlyArray<string>
  readonly hide: (runId: string) => void
}

/** `order` without the cleared heals, in the same order. */
export function withoutHidden(
  order: ReadonlyArray<string>,
  hidden: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (hidden.length === 0) return order
  const cleared = new Set(hidden)
  return order.filter((runId) => !cleared.has(runId))
}

/** `hidden` with `runId` last and never twice, cut to the newest MAX_HIDDEN_HEALS. */
export function addHidden(hidden: ReadonlyArray<string>, runId: string): string[] {
  return [...hidden.filter((id) => id !== runId), runId].slice(-MAX_HIDDEN_HEALS)
}

function storedIds(persistedState: unknown): string[] {
  if (persistedState === null || typeof persistedState !== 'object') return []
  const value: unknown = Reflect.get(persistedState, 'hidden')
  if (!Array.isArray(value)) return []
  return value.filter((id): id is string => typeof id === 'string').slice(-MAX_HIDDEN_HEALS)
}

/**
 * Heals the user cleared from the Home list. This only hides them on this computer: the heal
 * itself is untouched and stays under All heals.
 */
export const useHiddenHealsStore = create<HiddenHealsState>()(
  persist(
    (set) => ({
      hidden: [],
      hide: (runId) => set((state) => ({ hidden: addHidden(state.hidden, runId) })),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.hiddenHeals)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ hidden: state.hidden }),
      // Field by field: storage from another build or edited by hand cannot put a non-list here.
      merge: (persistedState, currentState) => ({
        ...currentState,
        hidden: storedIds(persistedState),
      }),
    },
  ),
)
