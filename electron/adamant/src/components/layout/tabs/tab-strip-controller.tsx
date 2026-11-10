// Ported from traycer clients/gui-app/src/components/layout/tabs/tab-strip-controller.tsx (MIT).
// Dropped with their features: split commands, task pinning, open-in-new-window, duplicate, the
// fixed Tracy entry and new-epic. Strip drag returns in P3, so the drop fields are always empty.
import { useCallback, useEffect, type ReactNode } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import {
  useActiveHeaderTab,
  useHeaderStripDropGroupId,
  useHeaderStripDropIndex,
  useHeaderStripOffsets,
} from '@/components/epic-canvas/dnd/dnd-store'
import { useCloseTabFlow } from '@/components/layout/tabs/use-close-tab-flow'
import {
  useAnySystemOverlayActive,
  useSystemTabModalActions,
} from '@/stores/tabs/use-system-tab-modal'
import { useHeaderStripItemIds, useHeaderTabs } from '@/stores/tabs/use-header-tabs'
import { useTabsStore } from '@/stores/tabs/store'
import { type HeaderTab } from '@/stores/tabs/types'
import { type StripItem } from '@/stores/tabs/layout'
import { type TabCustomizations, type TabGroups } from '@/stores/tabs/tab-groups'
import { registerDynamicActionHandler } from '@/lib/keybindings/dispatch'
import { homeTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { LANDING_ROUTE } from '@/lib/routes'
import { useHeaderTabIndicators, type HeaderTabIndicators } from './header-tab-presentation'
import { useHomeTabDrawn } from './use-home-tab-drawn'
// For its side effect: the entrance marks for tabs that join the strip.
import './strip-open-marks'

/**
 * Everything a tab strip does that is not layout: the projection it draws,
 * the per-tab handlers and the `epic.close` keybinding. Exactly one
 * presentation mounts over it at a time, so each registration stays single.
 * DOM ownership (the scroller, overflow measurement, wheel and reveal) belongs
 * to the presentation.
 */
export interface TabStripController {
  readonly headerItemIds: ReadonlyArray<string>
  readonly layoutItems: ReadonlyArray<StripItem>
  readonly groups: TabGroups | undefined
  readonly customizations: TabCustomizations | undefined
  readonly tabs: ReadonlyArray<HeaderTab>
  readonly activeItemId: string | null
  readonly homeTabDrawn: boolean
  readonly homeIsActive: boolean
  /** Home off, no tabs, on the landing route: the strip has nothing to draw. */
  readonly isEmptyLanding: boolean
  readonly dropIndicatorIndex: number | null
  /** The group the drop under way lands in, which decides where its line sits. */
  readonly dropGroupId: string | null
  /** The strip item being dragged, which the drop's line is placed around. */
  readonly dragSourceItemId: string | null
  readonly offsets: ReadonlyMap<string, number>
  readonly indicators: HeaderTabIndicators
  readonly onClose: (tab: HeaderTab) => void
  readonly onCloseOtherTabs: (tab: HeaderTab) => void
  readonly canCloseOtherTabs: boolean
  readonly onNewTab: () => void
  readonly onHomeTab: () => void
  readonly onCloseGroup: (groupId: string) => void
  /** Returned for the presentation to render, never rendered by the hook. */
  readonly dialogs: ReactNode
}

export function useTabStripController(): TabStripController {
  const navigate = useNavigate()
  const headerItemIds = useHeaderStripItemIds()
  const layoutItems = useTabsStore((state) => state.items)
  const allTabs = useHeaderTabs()
  const groups = useTabsStore((state) => state.groups)
  const customizations = useTabsStore((state) => state.customizations)
  const closeTabFlow = useCloseTabFlow()
  const { close: closeModal } = useSystemTabModalActions()
  const modalActive = useAnySystemOverlayActive()
  const activeItemId = useTabsStore((state) => state.activeItemId)
  const homeTabDrawn = useHomeTabDrawn()
  // `activeItemId === null` over a populated strip means Home holds the
  // selection; over an empty one it means the same thing, since Home is the
  // only surface left to hold it.
  const homeIsActive = homeTabDrawn && activeItemId === null
  const activePathname = useRouterState({
    select: (s) => s.location.pathname,
  })
  const dropIndicatorIndex = useHeaderStripDropIndex()
  const dropGroupId = useHeaderStripDropGroupId()
  const dragSourceItemId = useActiveHeaderTab()?.stripItemId ?? null
  const offsets = useHeaderStripOffsets()
  const indicators = useHeaderTabIndicators(allTabs)

  // Home is where a new heal starts ("what should Adamant fix?"), so the
  // strip's "+" and its Home item go to the same place.
  const onHomeTab = useCallback(() => {
    navigateToTabIntent(navigate, homeTabIntent(), undefined)
  }, [navigate])

  // The strip mounts inside every signed-in route, so it's the right
  // home for the universal "close active strip tab" chord. Registers
  // a dynamic handler for `epic.close` (default ⇧⌘W) so the chord
  // closes the active strip tab regardless of kind - heal, repository,
  // history, or settings - by routing through the close-flow. The
  // system-tab modal takes precedence: if it's open, the chord closes
  // the modal first instead of the underlying strip tab.
  const closeActiveStripTab = closeTabFlow.closeActiveTab
  useEffect(() => {
    return registerDynamicActionHandler('epic.close', () => {
      if (modalActive) {
        closeModal()
        return
      }
      closeActiveStripTab()
    })
  }, [closeActiveStripTab, closeModal, modalActive])

  return {
    headerItemIds,
    layoutItems,
    groups,
    customizations,
    tabs: allTabs,
    activeItemId,
    homeTabDrawn,
    homeIsActive,
    // Home is a fixed tab, so with it drawn there is always something to
    // render: the one control that gets the user back to Home must not
    // disappear exactly when it is the only surface open.
    isEmptyLanding: !homeTabDrawn && allTabs.length === 0 && activePathname === LANDING_ROUTE,
    dropIndicatorIndex,
    dropGroupId,
    dragSourceItemId,
    offsets,
    indicators,
    onClose: closeTabFlow.requestCloseTab,
    onCloseOtherTabs: closeTabFlow.closeOtherTabs,
    canCloseOtherTabs: headerItemIds.length > 1,
    onNewTab: onHomeTab,
    onHomeTab,
    onCloseGroup: closeTabFlow.closeGroup,
    dialogs: null,
  }
}
