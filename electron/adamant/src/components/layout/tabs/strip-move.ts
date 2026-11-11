import { type StripItem } from '@/stores/tabs/layout'
import { stripItemGroupId, type TabCustomizations } from '@/stores/tabs/tab-groups'

export type StripMoveDirection = 'backward' | 'forward'

/**
 * Where the tab menu's "Move" puts a strip item: the `targetIndex` to hand
 * `useTabsStore.moveRef`, or `null` when there is nowhere to go.
 *
 * A group's tabs stay together (the store's repair puts a stray back), so the
 * rule follows what a person sees. A grouped tab moves among its own group's
 * tabs and stops at the group's ends. An ungrouped tab steps over one
 * ungrouped neighbour, or over a whole group at once.
 *
 * Strip drag returns in P3; until then this is how a tab is reordered.
 */
export function stripMoveTarget(
  items: ReadonlyArray<StripItem>,
  customizations: TabCustomizations | undefined,
  itemId: string,
  direction: StripMoveDirection,
): number | null {
  const index = items.findIndex((item) => item.id === itemId)
  const item = items[index]
  if (item === undefined) return null
  const groupAt = (at: number): string | null => {
    const candidate = items[at]
    return candidate === undefined ? null : stripItemGroupId(candidate, customizations)
  }
  const step = direction === 'backward' ? -1 : 1
  const neighbour = index + step
  if (neighbour < 0 || neighbour >= items.length) return null
  const ownGroup = stripItemGroupId(item, customizations)
  const neighbourGroup = groupAt(neighbour)
  if (ownGroup !== null) {
    if (neighbourGroup !== ownGroup) return null
    // `moveRef` takes an insertion index in the strip as it is now.
    return direction === 'backward' ? index - 1 : index + 2
  }
  if (neighbourGroup === null) return direction === 'backward' ? index - 1 : index + 2
  // Over the neighbouring group's whole run.
  let edge = neighbour
  while (groupAt(edge + step) === neighbourGroup) edge += step
  return direction === 'backward' ? edge : edge + 1
}
