// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-strip-item-input.ts
// (MIT). Split commands, task pinning and strip drag are dropped (drag returns in P3).
import { type HeaderTab } from '@/stores/tabs/types'
import { type StripTabItemInput } from '../use-strip-tab-item'
import { type SideTabRowVariant } from './side-tab-row'
import { type StripSection, type StripTabMember } from './strip-sections'

/** Where a drop would land relative to one row. */
export type DropIndicator = 'before' | 'after' | null

/** The insertion line on the row it lands before, or after the last row. */
export function dropIndicatorOf(
  dropIndex: number | null,
  stripIndex: number,
  lastIndex: number,
): DropIndicator {
  if (dropIndex === stripIndex) return 'before'
  if (dropIndex === stripIndex + 1 && stripIndex === lastIndex) return 'after'
  return null
}

/** The controller's per-tab handlers every row takes. */
export interface SideStripHandlers {
  readonly onClose: (tab: HeaderTab) => void
  readonly onCloseOtherTabs: (tab: HeaderTab) => void
  readonly canCloseOtherTabs: boolean
}

export interface SideStripItemProps {
  readonly itemId: string
  readonly stripIndex: number
  /** The drag model's displacement along y. */
  readonly offset: number
  /** Tab members before this item; drives the Alt-digit badges. */
  readonly memberOffset: number
  readonly isActive: boolean
  readonly dropIndicator: DropIndicator
  readonly variant: SideTabRowVariant
  /** The item sits in its group's block or column, which carries the group's colour. */
  readonly inBlock: boolean
  /**
   * The section this item is in. `null` when the strip is not sectioned.
   */
  readonly lane: StripSection | null
  /** What each of the item's tabs draws in that section; `null` when unsectioned. */
  readonly members: ReadonlyArray<StripTabMember> | null
  readonly handlers: SideStripHandlers
}

/** Where one tab sits in the vertical strip, and whether it is active. */
export interface SideStripTabPlacement {
  readonly tab: HeaderTab
  readonly index: number
  readonly isActive: boolean
}

/** The per-tab hook's input for one tab in the vertical strip. */
export function stripTabItemInputOf(
  placement: SideStripTabPlacement,
  handlers: SideStripHandlers,
): StripTabItemInput {
  return {
    tab: placement.tab,
    index: placement.index,
    isActive: placement.isActive,
    onClose: handlers.onClose,
    onCloseOtherTabs: handlers.onCloseOtherTabs,
    canCloseOtherTabs: handlers.canCloseOtherTabs,
  }
}
