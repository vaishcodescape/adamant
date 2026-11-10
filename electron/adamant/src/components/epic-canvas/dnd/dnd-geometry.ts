// The two geometry shapes from traycer clients/gui-app/src/components/epic-canvas/dnd/dnd.ts
// (MIT). The rest of that module is Traycer's canvas drag model (dropped: canvas).

export interface RectLike {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface PointLike {
  readonly x: number
  readonly y: number
}
