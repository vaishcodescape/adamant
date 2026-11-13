/** A rectangle in CSS pixels from the window's top-left corner, as `getBoundingClientRect` gives. */
export interface PaneRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export function sameRect(a: PaneRect | null, b: PaneRect | null): boolean {
  if (a === null || b === null) return a === b
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** Whether there is at least a pixel to draw in. A hidden element measures as all zeros. */
export function isDrawable(rect: PaneRect): boolean {
  return rect.width >= 1 && rect.height >= 1
}

/** Whether two rectangles share any area. Touching edges do not count. */
export function rectsOverlap(a: PaneRect, b: PaneRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/**
 * Everything the app floats above its own page: menus, popovers, tooltips, hover cards,
 * dialogs, sheets, drawers and toasts. A tab's page is a native view drawn over the whole DOM,
 * so any of these that reaches into a browser pane would be hidden behind it.
 */
export const FLOATING_SURFACE_SELECTOR = [
  'popover-content',
  'dropdown-menu-content',
  'dropdown-menu-sub-content',
  'context-menu-content',
  'context-menu-sub-content',
  'tooltip-content',
  'hover-card-content',
  'select-content',
  'dialog-overlay',
  'dialog-content',
  'sheet-overlay',
  'sheet-content',
  'drawer-overlay',
  'drawer-content',
]
  .map((slot) => `[data-slot="${slot}"]`)
  .concat('[data-sonner-toast]')
  .join(',')

/** Whether any floating surface reaches into `area`. Surfaces with no size are not on screen. */
export function isCovered(area: PaneRect, surfaces: readonly PaneRect[]): boolean {
  return surfaces.some((surface) => isDrawable(surface) && rectsOverlap(area, surface))
}
