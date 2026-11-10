// Ported from traycer clients/gui-app/src/stores/settings/keybinding-store.ts (MIT). Storage is
// main's local settings file, and Traycer's migrations of its own older chords and renamed ids
// are gone: no Adamant profile predates this table.
/**
 * Update the keybindings docs whenever the persisted shape or storage key changes.
 */
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import {
  ACTION_IDS,
  ACTION_META,
  canonicalBinding,
  getDefaultBindings,
  type ActionId,
} from '@/lib/keybindings/actions'
import { type ChordString } from '@/lib/keybindings/chord'

/**
 * User-configured keyboard shortcuts. `bindings[id] === null` means the
 * action is explicitly unbound and will not fire from any chord.
 *
 * Persisted to `localStorage` with `version: 1`. Hydration preserves custom
 * user bindings, while `mergePersistedKeybindings` carries forward narrow
 * default corrections that should apply to existing default users.
 */
export interface KeybindingState {
  readonly bindings: Readonly<Record<ActionId, ChordString | null>>
  setBinding: (id: ActionId, chord: ChordString) => void
  clearBinding: (id: ActionId) => void
  resetAll: () => void
}

const KEYBINDING_STORE_KEY = persistKey(STORE_KEYS.keybinding)

export const useKeybindingStore = create<KeybindingState>()(
  persist(
    (set) => ({
      bindings: getDefaultBindings(),
      setBinding: (id, chord) => {
        const canonical = canonicalBinding(ACTION_META[id], chord)
        set((state) => {
          if (state.bindings[id] === canonical) return state
          return { bindings: { ...state.bindings, [id]: canonical } }
        })
      },
      clearBinding: (id) => {
        set((state) => {
          if (state.bindings[id] === null) return state
          return { bindings: { ...state.bindings, [id]: null } }
        })
      },
      resetAll: () => {
        set({ bindings: getDefaultBindings() })
      },
    }),
    {
      ...basePersistOptions(KEYBINDING_STORE_KEY),
      storage: createJSONStorage(() => localSettingsStorage),
      merge: mergePersistedKeybindings,
    },
  ),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPersistedBindingValue(value: unknown): value is ChordString | null {
  return typeof value === 'string' || value === null
}

function readPersistedBindings(
  persistedState: unknown,
): Partial<Record<ActionId, ChordString | null>> | null {
  if (!isRecord(persistedState)) return null
  const { bindings } = persistedState
  if (!isRecord(bindings)) return null
  const persistedBindings: Partial<Record<ActionId, ChordString | null>> = {}
  for (const actionId of ACTION_IDS) {
    const value = bindings[actionId]
    if (isPersistedBindingValue(value)) {
      persistedBindings[actionId] = canonicalPersisted(actionId, value)
    }
  }
  return persistedBindings
}

/**
 * A stored binding in the form the dispatcher compares (`canonicalChord`), so a
 * value saved in another spelling, a shipped default's included, matches on
 * read with no migration.
 */
function canonicalPersisted(id: ActionId, value: ChordString | null): ChordString | null {
  return value === null ? null : canonicalBinding(ACTION_META[id], value)
}

function normalizePersistedBindings(
  bindings: Readonly<Partial<Record<ActionId, ChordString | null>>>,
): Readonly<Record<ActionId, ChordString | null>> {
  return { ...getDefaultBindings(), ...bindings }
}

function mergePersistedKeybindings(
  persistedState: unknown,
  currentState: KeybindingState,
): KeybindingState {
  // `persistedState === undefined` means the storage key is genuinely
  // missing (removed, `localStorage.clear()`'d, or first launch) - zustand's
  // persist passes `undefined` rather than skipping `merge` in that case.
  // Reset to defaults rather than keeping whatever is in memory, so a
  // cross-window "clear local data"/reset doesn't leave this window on a
  // stale custom map that a later edit could persist right back
  // (distinct from malformed-but-present data, which still falls back to
  // `currentState` below).
  if (persistedState === undefined) {
    return { ...currentState, bindings: getDefaultBindings() }
  }
  const bindings = readPersistedBindings(persistedState)
  if (bindings === null) return currentState
  return {
    ...currentState,
    bindings: normalizePersistedBindings(bindings),
  }
}

export function useBindingForAction(id: ActionId): ChordString | null {
  return useKeybindingStore((s) => s.bindings[id])
}
