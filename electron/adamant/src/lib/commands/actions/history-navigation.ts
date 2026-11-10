// Ported from traycer clients/gui-app/src/lib/commands/actions/history-navigation.ts (MIT).
// Traycer steps over entries whose task was closed and restores the landing tile first; every
// Adamant entry can be landed on, so a step is one `go` when the stack has somewhere to go.
import { type RouterHistory } from '@tanstack/react-router'
import { getHistoryController } from '@/lib/persistent-history'

export interface HistoryNavRouter {
  readonly history: RouterHistory
}

/**
 * Step back to the previous entry in the current router's history. A step with
 * nowhere to go is refused outright, because an offset-less `go` would still
 * notify and re-run the current route for nothing.
 */
export function goBack(router: HistoryNavRouter): void {
  navigateHistory(router, -1)
}

/** Step forward to the next entry, under the same rule as `goBack`. */
export function goForward(router: HistoryNavRouter): void {
  navigateHistory(router, 1)
}

function navigateHistory(router: HistoryNavRouter, direction: -1 | 1): void {
  const controller = getHistoryController(router.history)
  if (controller === null) {
    if (direction === -1) router.history.back()
    else router.history.forward()
    return
  }
  const available = direction === -1 ? controller.canGoBack() : controller.canGoForward()
  if (!available) return
  router.history.go(direction)
}
