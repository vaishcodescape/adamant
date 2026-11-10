// Ported from traycer clients/gui-app/src/components/layout/tabs/header-strip-geometry.ts (MIT).
// Only the layout-space reads the strip's overflow and reveal code use. The slot, group and
// session measurement for the strip drag model is gone with strip drag (returns in P3).
import { type StripAxis } from '@/components/epic-canvas/dnd/strip-axis'

export const HEADER_STRIP_SCROLL_TEST_ID = 'header-tab-strip-scroll'

interface HeaderStripLayoutRect {
  readonly start: number
  readonly end: number
  readonly extent: number
}

/**
 * The frame's rendered translate along `axis`, read from its computed
 * transform matrix: index 4 (x) or 5 (y) of `matrix(...)`, 12 or 13 of
 * `matrix3d(...)`. Zero when there is no transform.
 */
export function readTranslate(frame: HTMLElement, axis: StripAxis): number {
  const transform = getComputedStyle(frame).transform
  if (transform === 'none' || transform.length === 0) return 0
  const values = transform.slice(transform.indexOf('(') + 1, -1).split(',')
  const is3d = transform.startsWith('matrix3d(')
  const index = (is3d ? 12 : 4) + (axis.id === 'x' ? 0 : 1)
  const translate = Number(values[index])
  return Number.isFinite(translate) ? translate : 0
}

/**
 * Stable viewport bounds, along `axis`, of a strip item or one of its split
 * members. Remove the enclosing frame's displacement while retaining each
 * member's own offset, so a measurement never depends on how far a tween has run.
 */
export function readHeaderStripLayoutRect(
  element: HTMLElement,
  axis: StripAxis,
): HeaderStripLayoutRect {
  const rect = element.getBoundingClientRect()
  const frame = element.closest<HTMLElement>('[data-strip-item-id], [data-strip-group-chip-frame]')
  const translate = frame === null ? 0 : readTranslate(frame, axis)
  return {
    start: axis.mainStart(rect) - translate,
    end: axis.mainEnd(rect) - translate,
    extent: axis.mainExtent(rect),
  }
}
