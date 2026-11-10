// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/strip-needs-you-scope.tsx
// (MIT). The layout editor's sample scene is gone with the editor.
import { useMemo, type ReactNode } from 'react'
import { groupNeedsYouByEpic, useNeedsYouItems } from '@/stores/notifications/needs-you-items'
import { stripItemTabsOf, stripRunIdsOf, type StripItemsSource } from './strip-item-tabs'
import { StripNeedsYouContext, type StripNeedsYou } from './strip-needs-you-context'

/**
 * The heals waiting on the person, read once for the whole strip: grouped by
 * heal for each heal's own row, and the rest, whose heal has no row in the
 * strip, as the Needs you rows of their own, so nothing shows twice. Read in
 * every view, since the Needs you count counts a heal with no row too.
 */
export function StripNeedsYouScope(props: {
  readonly controller: StripItemsSource
  readonly children: ReactNode
}): ReactNode {
  const { headerItemIds, layoutItems, groups, customizations, tabs } = props.controller
  const items = useNeedsYouItems()
  const value = useMemo((): StripNeedsYou => {
    const runIds = stripRunIdsOf(
      stripItemTabsOf({ headerItemIds, layoutItems, groups, customizations, tabs }),
    )
    const byRun = groupNeedsYouByEpic(items)
    const nested = new Set([...runIds].flatMap((runId) => byRun.get(runId) ?? []))
    return { byRun, rowless: items.filter((item) => !nested.has(item)) }
  }, [items, headerItemIds, layoutItems, groups, customizations, tabs])
  return (
    <StripNeedsYouContext.Provider value={value}>{props.children}</StripNeedsYouContext.Provider>
  )
}
