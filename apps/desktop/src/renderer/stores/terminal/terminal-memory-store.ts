import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { type TerminalInfo } from '@adamant/desktop-contract'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'

/** What is kept of a terminal after its shell is gone: enough to name it and start it again. */
export interface RememberedTerminal {
  readonly title: string | null
  /** The folder it was started in. Main checks it again before a shell starts there. */
  readonly cwd: string
  readonly shell: string
}

// Twice what a window may hold: the open terminals, and as many again that have since ended.
const MAX_REMEMBERED = 32
const MAX_TEXT_LENGTH = 4096

/**
 * Shells do not outlive the app, but a tab that showed one does. This keeps the name and the
 * folder of recent terminals, so a pane whose shell ended with the last session can say which
 * terminal it was and offer to start it again in the same place.
 */
interface TerminalMemoryState {
  readonly remembered: Readonly<Record<string, RememberedTerminal>>
  /** Records main's current list. Terminals no longer in it stay until they age out. */
  readonly remember: (terminals: readonly TerminalInfo[]) => void
  /** Drops a terminal the user closed on purpose. */
  readonly forget: (terminalId: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const isShortText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT_LENGTH

/** The saved entries that still have the right shape; the file on disk is not trusted. */
export function parseRememberedTerminals(value: unknown): Record<string, RememberedTerminal> {
  if (!isRecord(value)) return {}
  const remembered: Record<string, RememberedTerminal> = {}
  for (const [id, entry] of Object.entries(value).slice(-MAX_REMEMBERED)) {
    if (!isRecord(entry) || !isShortText(entry.cwd) || entry.cwd.length === 0) continue
    remembered[id] = {
      title: isShortText(entry.title) ? entry.title : null,
      cwd: entry.cwd,
      shell: isShortText(entry.shell) ? entry.shell : '',
    }
  }
  return remembered
}

/**
 * The remembered terminals after main reports `terminals`: each one's latest name, with the
 * oldest entries dropped past the cap. Returns `current` itself when nothing changed, so a
 * report that says nothing new does not write to disk.
 */
export function rememberTerminals(
  current: Readonly<Record<string, RememberedTerminal>>,
  terminals: readonly TerminalInfo[],
): Readonly<Record<string, RememberedTerminal>> {
  let changed = false
  const next: Record<string, RememberedTerminal> = { ...current }
  for (const terminal of terminals) {
    const known = next[terminal.id]
    if (
      known !== undefined &&
      known.title === terminal.title &&
      known.cwd === terminal.launchCwd &&
      known.shell === terminal.shell
    ) {
      continue
    }
    next[terminal.id] = { title: terminal.title, cwd: terminal.launchCwd, shell: terminal.shell }
    changed = true
  }
  if (!changed) return current
  const ids = Object.keys(next)
  const open = new Set(terminals.map((terminal) => terminal.id))
  // Oldest first, and never one that is open right now.
  let excess = ids.length - MAX_REMEMBERED
  for (const id of ids) {
    if (excess <= 0) break
    if (open.has(id)) continue
    delete next[id]
    excess -= 1
  }
  return next
}

export const useTerminalMemoryStore = create<TerminalMemoryState>()(
  persist(
    (set) => ({
      remembered: {},
      remember: (terminals) =>
        set((state) => {
          const remembered = rememberTerminals(state.remembered, terminals)
          return remembered === state.remembered ? state : { remembered }
        }),
      forget: (terminalId) =>
        set((state) => {
          if (!(terminalId in state.remembered)) return state
          const remembered = { ...state.remembered }
          delete remembered[terminalId]
          return { remembered }
        }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.terminal)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ remembered: state.remembered }),
      merge: (persisted, current) => ({
        ...current,
        remembered: parseRememberedTerminals(isRecord(persisted) ? persisted.remembered : null),
      }),
    },
  ),
)
