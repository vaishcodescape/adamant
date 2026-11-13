import { createRouter } from '@tanstack/react-router'
import { type QueryClient } from '@tanstack/react-query'
import { createPersistentMemoryHistory } from '@/lib/persistent-history'
import { queryClient } from '@/lib/query-client'
import { tabRouteOptions } from '@/stores/tabs/registry'
import { useTabsStore } from '@/stores/tabs/store'
import { getHeaderTab } from '@/stores/tabs/use-header-tabs'
import { routeTree } from '@/routeTree.gen'

export interface AppRouterContext {
  queryClient: QueryClient
}

export type AppRouter = ReturnType<typeof createAppRouter>

/** Where the window opens: the tab that was active when it last closed, else the start page. */
function initialRoute(): string {
  const { items, activeItemId } = useTabsStore.getState()
  const item = items.find((candidate) => candidate.id === activeItemId)
  if (item === undefined || item.kind !== 'tab') return '/'
  return getHeaderTab(item.ref)?.route ?? '/'
}

export function createAppRouter() {
  return createRouter({
    routeTree,
    // The renderer is loaded from a file in the packaged app, so the URL bar is not the router's.
    history: createPersistentMemoryHistory(initialRoute()),
    defaultPreload: false,
    context: { queryClient },
  })
}

// Exported for `navigate` outside React (keybinding dispatch, the palette's actions).
export { tabRouteOptions }

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}
