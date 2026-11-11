import { useEffect, type ReactNode } from 'react'
import { ACTION_META } from '@/lib/keybindings/actions'
import { registerDynamicActionHandler } from '@/lib/keybindings/dispatch'
import { toggleVerticalTabs } from '@/lib/layout/layout-arrangement'
import { isMobileApp } from '@/lib/mobile-app'
import { useLayoutStore } from '@/stores/layout/layout-store'

/**
 * Registers "Toggle vertical tabs" with the keybinding registry: the tabs go
 * from the top to a vertical strip at the left, and from either side back to
 * the top.
 *
 * Mounted app-wide rather than by the strip, because the strip is drawn by a
 * different component in each placement and the command has to exist in both.
 */
export function TabStripKeybindingBridge(): ReactNode {
  const setArrangement = useLayoutStore((state) => state.setArrangement)
  useEffect(() => {
    if (ACTION_META['app.tabs.vertical.toggle'].desktopOnly && isMobileApp()) {
      return undefined
    }
    return registerDynamicActionHandler('app.tabs.vertical.toggle', () => {
      const arrangement = useLayoutStore.getState().arrangement
      setArrangement({
        ...arrangement,
        tabStripPlacement: toggleVerticalTabs(arrangement.tabStripPlacement),
      })
    })
  }, [setArrangement])
  return null
}
