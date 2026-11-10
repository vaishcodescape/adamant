// Ported from traycer clients/gui-app/src/lib/commands/context.ts (MIT). The epic canvas is a
// dropped feature; the active tab is the header tab whose route is the current pathname.
/**
 * `buildCommandContext(router)` snapshots the app state every
 * source cares about. Called when the palette opens.
 */
import { type KeybindingRouter } from '@/lib/keybindings/dispatch'
import { type CommandContext } from '@/lib/commands/types'
import { getHeaderTabs } from '@/stores/tabs/use-header-tabs'

export interface BuildCommandContextArgs {
  readonly router: KeybindingRouter
}

export function buildCommandContext(args: BuildCommandContextArgs): CommandContext {
  const pathname = args.router.getPathname()
  const active = getHeaderTabs().find((tab) => tab.route === pathname) ?? null
  return {
    pathname,
    router: args.router,
    activeTabId: active?.id ?? null,
  }
}
