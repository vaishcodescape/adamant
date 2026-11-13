import { type LucideIcon } from 'lucide-react'
import { type ChordString } from '@/lib/keybindings/chord'
import { type PaneGroupId, type SplitDirection } from '@/stores/workspace-view/pane-layout'

/** One icon on the rail, and the sidebar panel it opens. */
export interface ShellPanel<Id extends string = string> {
  readonly id: Id
  readonly title: string
  readonly icon: LucideIcon
  /** How many things the panel lists, drawn on its icon. Zero draws nothing. */
  readonly count: number
}

/** How a pane's tab reads in the strip. */
export interface PaneDescriptor {
  /** Short: a file's name, a terminal's title. */
  readonly title: string
  readonly icon: LucideIcon
  /** The long form for the tab's tooltip (a file's path), or null when the title says it all. */
  readonly detail: string | null
  /** Holds edits that are not saved yet: the tab shows a dot where its close button sits. */
  readonly modified?: boolean
}

/** One row of the strip's "+" menu. */
export interface PaneOpenerItem {
  readonly id: string
  readonly label: string
  readonly icon: LucideIcon
  /** The chord bound to the same action, shown at the row's end. */
  readonly shortcut: ChordString | null
  /** Why the row cannot be used right now, shown under its label; null when it can. */
  readonly disabledReason: string | null
  readonly onSelect: () => void
}

/** What the canvas asks of the surface that owns the layout. */
export interface PaneCanvasController<Id extends string> {
  readonly select: (group: PaneGroupId, pane: Id) => void
  readonly close: (pane: Id) => void
  readonly closeOthers: (group: PaneGroupId, pane: Id) => void
  readonly closeToRight: (group: PaneGroupId, pane: Id) => void
  readonly split: (pane: Id, direction: SplitDirection) => void
  readonly moveToOtherGroup: (pane: Id) => void
  /** Drops a tab into a group in front of the tab now at `index` there. */
  readonly move: (pane: Id, group: PaneGroupId, index: number) => void
  readonly focusGroup: (group: PaneGroupId) => void
  readonly closeSecondaryGroup: () => void
  readonly setSplitRatio: (ratio: number) => void
}

/**
 * The sidebar panel's element id, which its rail tab names in `aria-controls`. `scopeId` is the
 * surface's own `useId`, so two surfaces never share an id.
 */
export function shellPanelDomId(scopeId: string, panel: string): string {
  return `${scopeId}-panel-${panel}`
}

// A pane id can be a file path; an element id cannot hold a space, and `aria-controls` reads
// one as the end of the id.
function domToken(pane: string): string {
  return encodeURIComponent(pane)
}

/** The id a tab labels its pane body with. */
export function paneTabDomId(scopeId: string, group: PaneGroupId, pane: string): string {
  return `${scopeId}-tab-${group}-${domToken(pane)}`
}

export function paneBodyDomId(scopeId: string, group: PaneGroupId, pane: string): string {
  return `${scopeId}-pane-${group}-${domToken(pane)}`
}
