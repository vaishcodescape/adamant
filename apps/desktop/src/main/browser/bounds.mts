// Where a browser tab's view may be drawn. No Electron here, so the tests can load it directly.
import type { BrowserTabBounds } from '@adamant/desktop-contract'

export interface ViewSize {
  readonly width: number
  readonly height: number
}

export interface ViewRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

/** The rectangle a renderer sent, or null when it is not four finite numbers. */
export function boundsArgument(value: unknown): BrowserTabBounds | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { x, y, width, height } = value as Record<string, unknown>
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    return null
  }
  return { x, y, width, height }
}

const clamp = (value: number, max: number): number => Math.min(Math.max(value, 0), max)

/**
 * The rectangle a tab's view takes: the renderer's CSS pixels scaled by the window's zoom, put
 * on whole pixels and cut to the window's content, so a page can never be drawn outside the
 * window it belongs to. Null when nothing of the rectangle is left to draw.
 */
export function viewRect(
  bounds: BrowserTabBounds,
  content: ViewSize,
  zoom: number,
): ViewRect | null {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const maxX = Math.max(0, Math.floor(content.width))
  const maxY = Math.max(0, Math.floor(content.height))
  // Edges are rounded, not sizes: two panes that share an edge then share it after rounding too.
  const left = clamp(Math.round(bounds.x * scale), maxX)
  const top = clamp(Math.round(bounds.y * scale), maxY)
  const right = clamp(Math.round((bounds.x + bounds.width) * scale), maxX)
  const bottom = clamp(Math.round((bounds.y + bounds.height) * scale), maxY)
  if (!(right > left) || !(bottom > top)) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}
