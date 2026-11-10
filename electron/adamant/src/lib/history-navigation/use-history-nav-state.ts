// Ported from traycer clients/gui-app/src/lib/history-navigation/use-history-nav-state.ts (MIT).
// Every entry is eligible here (see index.ts), so the state is the controller's own answer.
import { useCallback, useRef, useSyncExternalStore } from 'react'
import { useRouter } from '@tanstack/react-router'
import { getHistoryController } from '@/lib/persistent-history'

export interface HistoryNavState {
  readonly canGoBack: boolean
  readonly canGoForward: boolean
}

const DISABLED_STATE: HistoryNavState = {
  canGoBack: false,
  canGoForward: false,
}

const BACK_ONLY_STATE: HistoryNavState = {
  canGoBack: true,
  canGoForward: false,
}

/**
 * Whether Back and Forward have somewhere to go. Read through
 * `useSyncExternalStore` against the history controller, so the arrows follow
 * the stack without forcing a route load; the snapshot keeps its identity until
 * an answer changes.
 */
export function useHistoryNavState(): HistoryNavState {
  const router = useRouter()
  const controller = getHistoryController(router.history)
  const cacheRef = useRef<HistoryNavState>(DISABLED_STATE)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (controller === null) return router.history.subscribe(onStoreChange)
      return controller.subscribe(onStoreChange)
    },
    [controller, router],
  )

  const getSnapshot = useCallback(() => {
    if (controller === null) {
      return router.history.canGoBack() ? BACK_ONLY_STATE : DISABLED_STATE
    }
    const previous = cacheRef.current
    const canGoBack = controller.canGoBack()
    const canGoForward = controller.canGoForward()
    if (previous.canGoBack === canGoBack && previous.canGoForward === canGoForward) {
      return previous
    }
    const next: HistoryNavState = { canGoBack, canGoForward }
    cacheRef.current = next
    return next
  }, [controller, router])

  return useSyncExternalStore(subscribe, getSnapshot)
}
