// Stub for traycer clients/gui-app/src/lib/browser-view/tiles/tile-rect-registry.ts (MIT). Traycer
// registered browser tiles (dropped: browsers) so toasts could avoid them; Adamant has none, so
// the registry is always empty.

/** A CSS-pixel rect in viewport coordinates, as `DOMRect` reports them. */
export interface TileRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

export function listTileRects(): readonly TileRect[] {
  return []
}

export function aNativeTileIsPresented(): boolean {
  return false
}

export function subscribeTileRects(_listener: () => void): () => void {
  return () => {}
}

export function rectsIntersect(first: TileRect, second: TileRect): boolean {
  return (
    first.left < second.right &&
    first.right > second.left &&
    first.top < second.bottom &&
    first.bottom > second.top
  )
}
