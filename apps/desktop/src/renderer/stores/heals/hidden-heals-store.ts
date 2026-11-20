import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { type RunStatus } from '@adamant/desktop-contract'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'

// Enough for every heal the Home list shows; an older id is a heal the API no longer lists.
export const MAX_HIDDEN_HEALS = 500

/** A heal the user cleared, with the status it had then. */
export interface HiddenHeal {
  readonly runId: string
  readonly status: string
}

interface HiddenHealsState {
  /** Heals the user cleared from the Home list, oldest first. */
  readonly hidden: ReadonlyArray<HiddenHeal>
  readonly hide: (runId: string, status: RunStatus) => void
}

/**
 * `order` without the cleared heals, in the same order. A heal whose status has moved on since
 * it was cleared shows again: one cleared while it ran must not stay hidden once it needs you.
 */
export function withoutHidden(
  order: ReadonlyArray<string>,
  heals: Readonly<Record<string, { readonly status: string }>>,
  hidden: ReadonlyArray<HiddenHeal>,
): ReadonlyArray<string> {
  if (hidden.length === 0) return order
  const cleared = new Map(hidden.map((heal) => [heal.runId, heal.status]))
  return order.filter((runId) => {
    const status = cleared.get(runId)
    return status === undefined || heals[runId]?.status !== status
  })
}

/** `hidden` with `runId` last and never twice, cut to the newest MAX_HIDDEN_HEALS. */
export function addHidden(
  hidden: ReadonlyArray<HiddenHeal>,
  runId: string,
  status: string,
): HiddenHeal[] {
  return [...hidden.filter((heal) => heal.runId !== runId), { runId, status }].slice(
    -MAX_HIDDEN_HEALS,
  )
}

function storedHeals(persistedState: unknown): HiddenHeal[] {
  if (persistedState === null || typeof persistedState !== 'object') return []
  const value: unknown = Reflect.get(persistedState, 'hidden')
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (heal): heal is HiddenHeal =>
        heal !== null &&
        typeof heal === 'object' &&
        typeof Reflect.get(heal, 'runId') === 'string' &&
        typeof Reflect.get(heal, 'status') === 'string',
    )
    .map((heal) => ({ runId: heal.runId, status: heal.status }))
    .slice(-MAX_HIDDEN_HEALS)
}

/**
 * Heals the user cleared from the Home list. This only hides them on this computer: the heal
 * itself is untouched and stays under All heals.
 */
export const useHiddenHealsStore = create<HiddenHealsState>()(
  persist(
    (set) => ({
      hidden: [],
      hide: (runId, status) => set((state) => ({ hidden: addHidden(state.hidden, runId, status) })),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.hiddenHeals)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ hidden: state.hidden }),
      // Field by field: storage from another build or edited by hand cannot put a non-list here.
      merge: (persistedState, currentState) => ({
        ...currentState,
        hidden: storedHeals(persistedState),
      }),
    },
  ),
)
