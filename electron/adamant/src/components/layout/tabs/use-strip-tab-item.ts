// Ported from traycer clients/gui-app/src/components/layout/tabs/use-strip-tab-item.ts (MIT). A
// heal tab's behaviour: activation, keyboard, long-press menu, leader badge and the merged
// indicator. Epic rename, task pinning and strip drag are dropped (epic tasks; drag lands in P3),
// so `rename` never edits and `dragListeners` is always empty.
import { useCallback, useRef, type KeyboardEvent, type TouchEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { type DraggableSyntheticListeners } from '@dnd-kit/core'
import { useHealWaitingReason } from '@/hooks/heals/use-heal-activity'
import { useInlineRename, type InlineRename } from '@/hooks/ui/use-inline-rename'
import { useTabLeaderModifierForIndex } from '@/providers/keybinding-context'
import { leaderDigitFor, leaderHint } from '@/components/ui/leader-digit-shortcuts'
import { useSurfaceNotificationIndicatorState } from '@/components/notifications/notification-indicator-context'
import { useHeaderTabTitle } from './header-tab-presentation'
import { withWaitingIndicator } from './tab-waiting'
import { tabResolveIntent } from '@/stores/tabs/registry'
import { type HeaderTabKind } from '@/stores/tabs/registry'
import { tabAppearance, type HeaderTab, type HeaderTabAppearance } from '@/stores/tabs/types'
import { navigateToTabIntent } from '@/lib/tab-navigation'
import { tabRefKey } from '@/stores/tabs/layout'
import { type NotificationIndicatorState } from '@/stores/notifications/notification-indicator-state'

const LONG_PRESS_CONTEXT_MENU_MS = 500

export interface StripTabItemInput {
  readonly tab: HeaderTab
  /** Member index; drives the Alt-digit leader badge. */
  readonly index: number
  readonly isActive: boolean
  readonly onClose: (tab: HeaderTab) => void
  readonly onCloseOtherTabs: (tab: HeaderTab) => void
  readonly canCloseOtherTabs: boolean
}

/** Attributes and handlers for the element that IS the tab. */
export interface StripTabRootProps {
  readonly role: 'tab'
  readonly tabIndex: 0
  readonly 'aria-selected': boolean
  readonly 'data-testid': string
  readonly 'data-header-tab-key': string
  readonly 'data-tab-kind': HeaderTabKind
  readonly 'data-tab-index': number
  readonly onClick: () => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
  readonly onTouchStart: (event: TouchEvent<HTMLDivElement>) => void
  readonly onTouchMove: () => void
  readonly onTouchEnd: () => void
  readonly onTouchCancel: () => void
}

export interface StripTabLeaderBadge {
  readonly modifier: 'alt'
  readonly index: number
  readonly hint: string
}

export interface StripTabItem {
  readonly rootRef: (node: HTMLDivElement | null) => void
  /** Spread AFTER `dragListeners`, so the tab's own key handler wins. */
  readonly rootProps: StripTabRootProps
  readonly dragListeners: DraggableSyntheticListeners
  readonly isDragging: boolean
  readonly appearance: HeaderTabAppearance | null
  /** The notification indicator with the waiting reason merged in. */
  readonly indicatorState: NotificationIndicatorState
  readonly displayName: string
  readonly displayTab: HeaderTab
  readonly canClose: boolean
  readonly canEditTitle: boolean
  readonly rename: InlineRename
  readonly leaderBadge: StripTabLeaderBadge | null
  readonly close: () => void
}

/**
 * Every per-tab behaviour of a strip tab - activation, long-press menu, leader
 * badge and the merged indicator - independent of how the tab is painted.
 */
export function useStripTabItem(input: StripTabItemInput): StripTabItem {
  const { tab, index, isActive, onClose } = input
  const runId = tab.kind === 'heal' ? tab.runId : null
  const appearance = tabAppearance(tab)
  const notificationState = useSurfaceNotificationIndicatorState(runId)
  const indicatorState = withWaitingIndicator(notificationState, useHealWaitingReason(runId))
  const tabRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useCallback((node: HTMLDivElement | null) => {
    tabRef.current = node
  }, [])
  const longPressTimerRef = useRef<number | null>(null)
  const modifier = useTabLeaderModifierForIndex(index)
  const navigate = useNavigate()
  const { displayName } = useHeaderTabTitle(tab)
  const canClose = tab.kind === 'heal' || tab.kind === 'repository' ? tab.canClose : true
  // A heal is titled by its repository and commit; there is nothing to rename.
  const rename = useInlineRename({ value: displayName, canEdit: false, onCommit: () => undefined })

  const activateTab = useCallback(() => {
    if (rename.isEditing) return
    navigateToTabIntent(navigate, tabResolveIntent(tab), undefined)
  }, [navigate, rename.isEditing, tab])
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (rename.isEditing) return
      // A key on a button inside the tab (close, chevron) is that button's.
      if (event.target !== event.currentTarget) return
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      activateTab()
    },
    [activateTab, rename.isEditing],
  )
  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current === null) return
    window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = null
  }, [])
  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      cancelLongPress()
      if (event.touches.length !== 1) return
      const touch = event.touches[0]
      if (touch === undefined) return
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null
        tabRef.current?.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: touch.clientX,
            clientY: touch.clientY,
          }),
        )
      }, LONG_PRESS_CONTEXT_MENU_MS)
    },
    [cancelLongPress],
  )
  const close = useCallback(() => onClose(tab), [tab, onClose])

  const leaderBadge: StripTabLeaderBadge | null =
    modifier === null
      ? null
      : {
          modifier,
          index,
          hint: leaderHint(leaderDigitFor(index), modifier, 'to switch to', displayName),
        }
  return {
    rootRef,
    rootProps: {
      role: 'tab',
      tabIndex: 0,
      'aria-selected': isActive,
      'data-testid': `tab-${tab.kind}-${tab.id}`,
      'data-header-tab-key': tabRefKey(tab),
      'data-tab-kind': tab.kind,
      'data-tab-index': index,
      onClick: activateTab,
      onKeyDown: handleKeyDown,
      onTouchStart: handleTouchStart,
      onTouchMove: cancelLongPress,
      onTouchEnd: cancelLongPress,
      onTouchCancel: cancelLongPress,
    },
    dragListeners: undefined,
    isDragging: false,
    appearance,
    indicatorState,
    displayName,
    displayTab: tab,
    canClose,
    canEditTitle: false,
    rename,
    leaderBadge,
    close,
  }
}
