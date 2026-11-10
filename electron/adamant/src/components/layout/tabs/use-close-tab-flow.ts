// Ported from traycer clients/gui-app/src/components/layout/dialogs/use-close-tab-flow.tsx (MIT).
// The unsynced-edits gate, the organization (account groups) bookkeeping, tab recovery batching
// and the "close the window with its last blank tab" rule belong to dropped features (epic
// documents, organization, multi-window), so a close here is: capture the neighbour, close, focus.
import { useCallback, useMemo } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { navigateToTabIntent } from '@/lib/tab-navigation'
import { readTabStripLayout } from '@/stores/tabs/store'
import { findStripItemForRef, flattenStripItemRefs, tabRefKey } from '@/stores/tabs/layout'
import { getHeaderTabs } from '@/stores/tabs/use-header-tabs'
import { tabMatchesPath, tabResolveIntent } from '@/stores/tabs/registry'
import { type HeaderTab } from '@/stores/tabs/types'
import { useTabCloseCommand } from '@/components/layout/tabs/use-tab-close-command'
import { useNeighborTabPicker } from '@/components/layout/tabs/use-neighbor-tab-picker'

export interface CloseTabFlow {
  readonly requestCloseTab: (tab: HeaderTab) => void
  readonly closeOtherTabs: (tab: HeaderTab) => void
  readonly closeActiveTab: () => void
  readonly closeGroup: (groupId: string) => void
}

export function useCloseTabFlow(): CloseTabFlow {
  const navigate = useNavigate()
  const router = useRouter()
  const closeTab = useTabCloseCommand()
  const picker = useNeighborTabPicker()

  const requestCloseTab = useCallback(
    (tab: HeaderTab) => {
      const captured = picker.capture(tab)
      closeTab(tab)
      picker.navigateToCaptured(captured)
    },
    [closeTab, picker],
  )

  const closeOtherTabs = useCallback(
    (target: HeaderTab) => {
      const layout = readTabStripLayout()
      const targetItem = findStripItemForRef(layout, { kind: target.kind, id: target.id })
      if (targetItem === null) return
      const preserved = new Set(flattenStripItemRefs(targetItem).map(tabRefKey))
      for (const other of getHeaderTabs()) {
        if (!preserved.has(tabRefKey(other))) closeTab(other)
      }
      navigateToTabIntent(navigate, tabResolveIntent(target), undefined)
    },
    [closeTab, navigate],
  )

  const closeGroup = useCallback(
    (groupId: string) => {
      // Read at close time, not subscribed: a pathname dep would rebuild this
      // (and every row's `onCloseGroup` prop) on each navigation.
      const pathname = router.state.location.pathname
      const layout = readTabStripLayout()
      const members = getHeaderTabs().filter(
        (tab) => layout.customizations?.[tabRefKey(tab)]?.groupId === groupId,
      )
      const active = members.find((tab) => tabMatchesPath(tab, pathname))
      for (const tab of members) {
        if (tab !== active) closeTab(tab)
      }
      // Last, through the full flow, so focus lands on what survived the group.
      if (active !== undefined) requestCloseTab(active)
    },
    [closeTab, requestCloseTab, router],
  )

  const closeActiveTab = useCallback(() => {
    const pathname = router.state.location.pathname
    const active = getHeaderTabs().find((tab) => tabMatchesPath(tab, pathname))
    if (active !== undefined) requestCloseTab(active)
  }, [requestCloseTab, router])

  return useMemo(
    () => ({ requestCloseTab, closeOtherTabs, closeActiveTab, closeGroup }),
    [closeActiveTab, closeGroup, closeOtherTabs, requestCloseTab],
  )
}
