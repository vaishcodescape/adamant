// Ported from traycer clients/gui-app/src/components/layout/tabs/tab-strip.tsx (MIT). The split
// item, the fixed Tracy entry, the hydration skeleton (stores are seeded before the first render)
// and the pin, duplicate and new-window props are gone with those features.
import { tabRefKey } from '@/stores/tabs/layout'
import { useLayoutSurface } from '@/components/layout-editor/use-layout-surface'
import { HiddenTabsMenu } from './hidden-tabs-menu'
import { useHiddenHeaderTabs } from './use-hidden-header-tabs'
import { TabGroupChip } from './tab-group-chip'
import { TabGroupChipFrame } from './tab-group-chip-frame'
import { stripRowsOf } from './tab-strip-rows'
import { stripDropLine, tabDropSide } from './strip-drop-line'
import { memo, Fragment, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { HORIZONTAL_STRIP_AXIS } from '@/components/epic-canvas/dnd/strip-axis'
import { useNavigate } from '@tanstack/react-router'
import { revealSelectedMember, useStripScroller } from './use-strip-scroller'
import { useOpenStripEntrances } from './use-strip-entrance'
import { useAppearanceHeaderStripItem } from '@/stores/tabs/use-header-tabs'
import { tabResolveIntent } from '@/stores/tabs/registry'
import { type HeaderTab } from '@/stores/tabs/types'
import { navigateToTabIntent } from '@/lib/tab-navigation'
import { TabItem } from '@/components/layout/tabs/tab-strip-item'
import { TabStripNewButton } from '@/components/layout/tabs/tab-strip-new-button'
import { HomeStripSlot } from '@/components/layout/tabs/tab-strip-home-item'
import {
  useTabStripController,
  type TabStripController,
} from '@/components/layout/tabs/tab-strip-controller'
import { TabStripIndicatorScope } from '@/components/layout/tabs/tab-strip-indicator-scope'
import { StripNeedsYouScope } from '@/components/layout/tabs/side-strip/strip-needs-you-scope'
import { StripSectionsScope } from '@/components/layout/tabs/side-strip/strip-sections-scope'
import { useArrangementValue } from '@/lib/layout-overrides'
import { useHorizontalWheelScroll } from '@/hooks/use-horizontal-wheel-scroll'
import { useStripExitGhosts, type StripExitGhost } from './strip-exit-ghosts'
import { StripExitGhostSpacer } from './strip-exit-ghost-spacer'
import { useSelectionTravel } from './strip-selection-travel'
import { StripSelectionTraveller } from './strip-selection-traveller'
import { useJoinGlowStore } from './join-glow'

export function TabStrip() {
  const tabListRef = useRef<HTMLDivElement | null>(null)
  const controller = useTabStripController()
  const {
    headerItemIds,
    layoutItems,
    groups,
    customizations,
    activeItemId,
    dropIndicatorIndex,
    dropGroupId,
    dragSourceItemId,
  } = controller
  const allTabs = controller.tabs
  const navigate = useNavigate()
  const handleWheel = useHorizontalWheelScroll()
  const taskTabLayout = useArrangementValue('taskTabLayout')
  const { setScrollElement, hiddenTabKeys, hasOverflow, revealTab } =
    useHiddenHeaderTabs(taskTabLayout)
  const hiddenTabs = useMemo(() => {
    const left = new Set(hiddenTabKeys.left)
    const right = new Set(hiddenTabKeys.right)
    return {
      left: allTabs.filter((tab) => left.has(tabRefKey(tab))),
      right: allTabs.filter((tab) => right.has(tabRefKey(tab))),
    }
  }, [allTabs, hiddenTabKeys])
  const handleActivateHiddenTab = useCallback(
    (tab: HeaderTab) => {
      navigateToTabIntent(navigate, tabResolveIntent(tab), undefined)
      revealTab(tabRefKey(tab))
    },
    [navigate, revealTab],
  )
  const rows = useMemo(
    () => stripRowsOf(headerItemIds, layoutItems, groups, customizations),
    [headerItemIds, layoutItems, groups, customizations],
  )
  // The drop's line, among the tabs that are drawn (a collapsed group's are
  // not), which is how the drag model counts them.
  const drawnRows = useMemo(() => rows.filter((row) => !row.hidden), [rows])
  const dropLine = useMemo(() => {
    const sourceIndex = drawnRows.findIndex((row) => row.itemId === dragSourceItemId)
    return stripDropLine(
      drawnRows.map((row) => row.group?.groupId ?? null),
      dropIndicatorIndex,
      dropGroupId,
      sourceIndex < 0 ? null : sourceIndex,
    )
  }, [drawnRows, dropIndicatorIndex, dropGroupId, dragSourceItemId])
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const travellerRef = useRef<HTMLSpanElement | null>(null)
  const setScrollExtras = useCallback(
    (node: HTMLDivElement | null) => {
      scrollerRef.current = node
      setScrollElement(node)
    },
    [setScrollElement],
  )
  // Before `useStripScroller`: the slots it opens are measured and held shut
  // before the activation reveal runs, and it keeps the selection in view
  // while they grow, which that one-off reveal cannot.
  const revealSelection = useCallback(() => {
    const scroller = scrollerRef.current
    if (scroller !== null) revealSelectedMember(scroller, HORIZONTAL_STRIP_AXIS)
  }, [])
  useOpenStripEntrances(revealSelection)
  const setScrollerNode = useStripScroller({
    axis: HORIZONTAL_STRIP_AXIS,
    activeItemId,
    itemCount: headerItemIds.length,
    extraRef: setScrollExtras,
  })
  // After `useStripScroller`, whose reveal has by then scrolled the
  // destination into view for the travel to measure.
  useSelectionTravel({ scrollerRef, travellerRef, activeItemId, layoutItems })
  // The rows as drawn, so a group that collapses or expands counts as well as
  // a close: a spacer whose row it hid is not drawn to finish closing.
  const drawnRowsKey = useMemo(
    () =>
      rows
        .map((row) =>
          [
            row.groupStart === null ? '' : `chip:${row.groupStart.groupId}`,
            `${row.hidden ? 'hidden' : 'item'}:${row.itemId}`,
          ].join(' '),
        )
        .join('\n'),
    [rows],
  )
  const { ghosts, settleGhost } = useStripExitGhosts(scrollerRef, drawnRowsKey)
  const ghostBefore = useMemo(() => {
    const byAnchor = new Map<string | null, StripExitGhost>()
    for (const ghost of ghosts) byAnchor.set(ghost.beforeAnchor, ghost)
    return byAnchor
  }, [ghosts])
  const renderGhost = (anchor: string | null): ReactNode => {
    const ghost = ghostBefore.get(anchor)
    return ghost === undefined ? null : (
      <StripExitGhostSpacer key={ghost.key} ghost={ghost} onSettled={settleGhost} />
    )
  }
  const joinGlowing = useJoinGlowStore((state) => state.glowing)
  const surfaceRef = useLayoutSurface('topBar')
  const stripRef = useCallback(
    (node: HTMLDivElement | null) => {
      tabListRef.current = node
      surfaceRef(node)
    },
    [surfaceRef],
  )

  // On the empty landing route the strip draws no tabs; the header's own
  // actions stay, so no control is lost. Its sections are still read: the bell counts the tasks that need the
  // person as the sidebar would.
  if (controller.isEmptyLanding) {
    return <TabStripSectionsScope controller={controller}>{null}</TabStripSectionsScope>
  }

  return (
    <TabStripSectionsScope controller={controller}>
      <div
        ref={stripRef}
        tabIndex={-1}
        role="tablist"
        aria-label="Open tabs"
        data-testid="tab-strip"
        data-tab-layout={taskTabLayout}
        data-join-glow={joinGlowing ? '' : undefined}
        className="group/strip relative flex min-w-0 flex-1 items-end"
      >
        {/* Outside the scrollable list and before it: Home is fixed, so it
            must not scroll away with the heal tabs. */}
        {controller.homeTabDrawn ? (
          <HomeStripSlot isActive={controller.homeIsActive} onActivate={controller.onHomeTab} />
        ) : null}
        <div className="relative flex min-w-0 max-w-full flex-[0_1_auto] items-end">
          {hasOverflow ? (
            <HiddenTabsMenu
              tabs={hiddenTabs.left}
              side="left"
              fallbackFocusRef={tabListRef}
              onActivate={handleActivateHiddenTab}
            />
          ) : null}
          <div
            // The reveal above needs the scrolling box itself.
            ref={setScrollerNode}
            data-testid="header-tab-strip-scroll"
            data-strip-axis="x"
            data-strip-edge="top"
            onWheel={handleWheel}
            // `relative` so the selection traveller is placed in the strip's
            // own scrolling content, scrolled and clipped with the tabs. The
            // clip reaches 3px under the tabs, as far as their colour lines
            // drop (`TabColorEdgeLine`), with no change to the layout.
            className="no-scrollbar relative -mb-0.75 flex min-w-0 max-w-full flex-[0_1_auto] touch-pan-x items-end overflow-x-auto overscroll-x-contain pb-0.75 [-webkit-app-region:no-drag]"
          >
            <StripSelectionTraveller ref={travellerRef} />
            {rows.map((row) => {
              const { itemId, stripIndex: index } = row
              return (
                <Fragment key={itemId}>
                  {row.groupStart !== null ? (
                    <>
                      {renderGhost(`chip:${row.groupStart.groupId}`)}
                      <TabGroupChipFrame groupId={row.groupStart.groupId}>
                        <TabGroupChip
                          groupId={row.groupStart.groupId}
                          group={row.groupStart.group}
                          onClose={controller.onCloseGroup}
                        />
                      </TabGroupChipFrame>
                    </>
                  ) : null}
                  {!row.hidden ? renderGhost(`item:${itemId}`) : null}
                  {!row.hidden ? (
                    <HeaderStripItemRenderer
                      itemId={itemId}
                      offsetX={controller.offsets.get(itemId) ?? 0}
                      memberOffset={row.memberOffset}
                      isActive={itemId === activeItemId}
                      isNextActive={headerItemIds[index + 1] === activeItemId}
                      isLastItem={index === headerItemIds.length - 1}
                      showDropIndicatorBefore={
                        tabDropSide(dropLine, drawnRows.indexOf(row)) === 'before'
                      }
                      showDropIndicatorAfter={
                        tabDropSide(dropLine, drawnRows.indexOf(row)) === 'after'
                      }
                      onClose={controller.onClose}
                      onCloseOtherTabs={controller.onCloseOtherTabs}
                      canCloseOtherTabs={controller.canCloseOtherTabs}
                    />
                  ) : null}
                </Fragment>
              )
            })}
            {renderGhost(null)}
          </div>
          {hasOverflow ? (
            <HiddenTabsMenu
              tabs={hiddenTabs.right}
              side="right"
              onActivate={handleActivateHiddenTab}
              fallbackFocusRef={tabListRef}
            />
          ) : null}
          {/* Placed by the strip: 4px after the last tab, centred on the row. */}
          <div className="ml-1 flex shrink-0 self-center">
            <TabStripNewButton onNewTab={controller.onNewTab} />
          </div>
        </div>
        {controller.dialogs}
      </div>
    </TabStripSectionsScope>
  )
}

/**
 * The strip's indicator scope, under the sections it publishes the Needs you
 * task count from, as the side strip reads them.
 */
function TabStripSectionsScope(props: {
  readonly controller: TabStripController
  readonly children: ReactNode
}): ReactNode {
  const { controller } = props
  return (
    <StripNeedsYouScope controller={controller}>
      <TabStripIndicatorScope indicators={controller.indicators}>
        <StripSectionsScope controller={controller}>{props.children}</StripSectionsScope>
      </TabStripIndicatorScope>
    </StripNeedsYouScope>
  )
}

interface HeaderStripItemRendererProps {
  readonly itemId: string
  readonly offsetX: number
  readonly memberOffset: number
  // Passed as named booleans rather than packed into one positional string.
  // `memo` compares primitives, so five props cost the same as one - and a
  // packed string spread magic indices across two components, where a wrong
  // index is a silent visual bug no type check can catch.
  readonly isActive: boolean
  readonly isNextActive: boolean
  readonly isLastItem: boolean
  readonly showDropIndicatorBefore: boolean
  readonly showDropIndicatorAfter: boolean
  readonly onClose: (tab: HeaderTab) => void
  readonly onCloseOtherTabs: (tab: HeaderTab) => void
  readonly canCloseOtherTabs: boolean
}

const HeaderStripItemRenderer = memo(function HeaderStripItemRenderer(
  props: HeaderStripItemRendererProps,
): ReactNode {
  const item = useAppearanceHeaderStripItem(props.itemId)
  const { isActive, isNextActive, isLastItem } = props
  // A split pair is kept as data and never drawn (no split UI), so only a tab
  // item reaches the strip.
  if (item === null || item.kind !== 'tab') return null
  const showSeparatorAfter = !isLastItem && !isActive && !isNextActive
  return (
    <TabItem
      tab={item.tab}
      index={props.memberOffset}
      stripItemId={item.id}
      offsetX={props.offsetX}
      isActive={isActive}
      showSeparatorAfter={showSeparatorAfter}
      showDropIndicatorBefore={props.showDropIndicatorBefore}
      showDropIndicatorAfter={props.showDropIndicatorAfter}
      onClose={props.onClose}
      onCloseOtherTabs={props.onCloseOtherTabs}
      canCloseOtherTabs={props.canCloseOtherTabs}
    />
  )
})
