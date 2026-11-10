// Stands in for traycer clients/gui-app/src/lib/persistent-history.ts (MIT). Traycer persists its
// memory history across launches and prunes dead entries; Adamant keeps the controller surface
// the back/forward buttons and the overlay close read (entries, index, can go back or forward),
// over TanStack's own memory history, for this session only.
import { createMemoryHistory, type RouterHistory } from '@tanstack/react-router'

export interface PersistentHistoryController {
  getEntries(): ReadonlyArray<string>
  getIndex(): number
  canGoBack(): boolean
  canGoForward(): boolean
  subscribe(cb: () => void): () => void
}

export const PERSISTENT_HISTORY_CONTROLLER: unique symbol = Symbol(
  'adamant.persistentHistoryController',
)

export type PersistentRouterHistory = RouterHistory & {
  readonly [PERSISTENT_HISTORY_CONTROLLER]: PersistentHistoryController
}

export function getHistoryController(history: RouterHistory): PersistentHistoryController | null {
  if (!(PERSISTENT_HISTORY_CONTROLLER in history)) return null
  return (history as PersistentRouterHistory)[PERSISTENT_HISTORY_CONTROLLER]
}

function stateIndex(state: unknown): number | null {
  if (typeof state !== 'object' || state === null) return null
  const index = (state as { __TSR_index?: unknown }).__TSR_index
  return typeof index === 'number' ? index : null
}

/** Electron loads the renderer from a file, so the router keeps its own stack in memory. */
export function createPersistentMemoryHistory(initialEntry: string): PersistentRouterHistory {
  const history = createMemoryHistory({ initialEntries: [initialEntry] })
  let entries: string[] = [history.location.href]
  let index = 0
  const listeners = new Set<() => void>()
  history.subscribe(({ location, action }) => {
    const next = stateIndex(location.state) ?? index
    if (action.type === 'PUSH') entries = [...entries.slice(0, next), location.href]
    else entries[next] = location.href
    index = next
    for (const listener of [...listeners]) listener()
  })
  const controller: PersistentHistoryController = {
    getEntries: () => entries,
    getIndex: () => index,
    canGoBack: () => index > 0,
    canGoForward: () => index < entries.length - 1,
    subscribe: (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
  }
  return Object.assign(history, { [PERSISTENT_HISTORY_CONTROLLER]: controller })
}
