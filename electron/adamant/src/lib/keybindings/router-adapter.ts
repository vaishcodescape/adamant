// Ported from traycer clients/gui-app/src/lib/keybindings/router-adapter.ts (MIT). The epic, bot
// and nested-focus navigations are gone with those features; what is left routes through
// Adamant's tab layer and the system-tab modals.
import { type RouterHistory, type UseNavigateResult } from '@tanstack/react-router'
import { type KeybindingRouter } from '@/lib/keybindings/dispatch'
import { goBack as goBackAction, goForward as goForwardAction } from '@/lib/commands/actions'
import { getHistoryController } from '@/lib/persistent-history'
import { historyNavChromeAvailable } from '@/lib/history-navigation/use-history-nav-available'
import { navigateToSettingsSection } from '@/lib/settings-navigation'
import { homeTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'
import { routeIntentViaModalBridge } from '@/stores/tabs/system-overlay-registry'

export interface KeybindingRouterSource {
  readonly state: {
    readonly location: {
      readonly pathname: string
    }
  }
  readonly history: RouterHistory
  readonly navigate: UseNavigateResult<string>
}

/**
 * Narrow a TanStack `AppRouter` to the `KeybindingRouter` shape the
 * dispatcher and command palette consume. Single source of truth: keeps
 * route strings + navigation calls in one place so command sources and
 * dispatch handlers never import the full router type.
 */
export function routerAdapterFor(router: KeybindingRouterSource): KeybindingRouter {
  return {
    getPathname: () => router.state.location.pathname,
    navigateHome: () => {
      navigateToTabIntent(router.navigate, homeTabIntent(), undefined)
    },
    navigateSettings: () => {
      const api = getSystemTabModalApi()
      if (api === null) return
      api.openSettings({ section: null, resetToGeneral: true, tab: null })
    },
    navigateToHistory: () => {
      const api = getSystemTabModalApi()
      if (api === null) return
      api.openHistory()
    },
    navigateSettingsSection: (sectionId) => {
      navigateToSettingsSection(sectionId)
    },
    navigateToTabIntent: (intent) => {
      // History and Settings open as modals unless their tab already exists; the modal
      // bridge makes that call, exactly as the header's buttons do.
      const api = getSystemTabModalApi()
      if (api !== null && routeIntentViaModalBridge(intent, api)) return
      navigateToTabIntent(router.navigate, intent, undefined)
    },
    goBack: () => goBackAction(router),
    goForward: () => goForwardAction(router),
    isHistoryNavAvailable: () => historyNavChromeAvailable(router.history),
    canGoBack: () => {
      const controller = getHistoryController(router.history)
      return controller !== null && controller.canGoBack()
    },
    canGoForward: () => {
      const controller = getHistoryController(router.history)
      return controller !== null && controller.canGoForward()
    },
  }
}
