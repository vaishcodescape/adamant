// The tab being dragged between a canvas's strips. A drag's own data cannot be read while it is
// over a target (only on drop), and the strips need to know what is coming to draw where it
// would land, so the drag is noted here for its duration. One pointer, so one drag at a time.

interface PaneDrag {
  /** The surface the tab belongs to: a tab is never dropped on another surface's strip. */
  readonly scopeId: string
  readonly pane: string
}

let active: PaneDrag | null = null

export const PANE_DRAG_MIME = 'application/x-adamant-pane'

export function beginPaneDrag(scopeId: string, pane: string): void {
  active = { scopeId, pane }
}

export function endPaneDrag(): void {
  active = null
}

/** The tab a strip of this surface is being offered, or null. */
export function draggedPane(scopeId: string): string | null {
  return active !== null && active.scopeId === scopeId ? active.pane : null
}
