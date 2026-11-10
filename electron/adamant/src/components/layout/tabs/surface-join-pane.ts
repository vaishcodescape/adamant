// Ported from traycer clients/gui-app/src/components/layout/tabs/surface-join-pane.ts (MIT). The
// rule is Traycer's, read for Adamant's kinds. The start page's terminal panel coverage and the
// split pair's shared sheet are gone with those features (the panel lands in P2c; no split UI).
import { type EdgeSide } from '@/lib/layout/layout-arrangement'
import { type TabRef } from '@/stores/tabs/types'
import { type HeaderStripItem } from '@/stores/tabs/use-header-tabs'
import { type SheetJoinPane } from './side-strip/side-tab-join'

/** The edge of its surface a tab joins: the top strip's, or a side strip's. */
export type JoinEdge = 'top' | EdgeSide

/**
 * The pane a surface shows along `edge`, which is the fill a tab joining it
 * there takes: the ground the surface's BODY paints at that edge, read per
 * kind.
 *
 * - Settings paints `--background`, with its rail (the sidebar's fill) down
 *   its left edge.
 * - A heal, a repository, Home and History paint their sheet's canvas. The
 *   heal view (P2b) revisits its arm when it has a body of its own.
 *
 * A side strip runs the whole length of the edge it joins, so a panel on that
 * side is what every row meets and the rule can name it. The top strip does
 * not: a panel that reaches the top edge (Settings' rail) is under only the
 * tabs that happen to sit over it, and a tab can straddle its edge. One fill
 * cannot be both grounds and the rule does not know where along the strip a
 * tab is, so a top tab joins in the body's ground wherever it sits.
 *
 * The switch is total on purpose, so a new kind has to say what its surface
 * paints.
 */
export function surfaceJoinPane(tab: TabRef, edge: JoinEdge): SheetJoinPane {
  switch (tab.kind) {
    case 'settings':
      return edge === 'left' ? 'panel' : 'surface'
    case 'heal':
    case 'repository':
    case 'home':
    case 'history':
      return 'canvas'
  }
}

/**
 * The pane a top strip item joins, from the strip's own projection of it. The
 * sliding selection box reads it for the item it flies to, which is the rule
 * that item's resting box reads, so both wear one fill. A split pair (kept as
 * data, never drawn) joins as its focused side would.
 */
export function headerItemJoinPane(item: HeaderStripItem): SheetJoinPane {
  if (item.kind === 'tab') return surfaceJoinPane(item.tab, 'top')
  const focused = item.focusedSide === 'left' ? item.left : item.right
  return focused.kind === 'tab' ? surfaceJoinPane(focused.tab, 'top') : 'canvas'
}

/** `surfaceJoinPane` for a tab that may not be there; `null` for no tab. */
export function useSurfaceJoinPane(tab: TabRef | null, edge: JoinEdge): SheetJoinPane | null {
  return tab === null ? null : surfaceJoinPane(tab, edge)
}

/** `headerItemJoinPane` for an item that may not be there; `null` for no item. */
export function useHeaderItemJoinPane(item: HeaderStripItem | null): SheetJoinPane | null {
  return item === null ? null : headerItemJoinPane(item)
}
