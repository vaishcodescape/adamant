// Traycer's first window fills the work area. The restored size underneath is
// 1280×800, and the window will not shrink below 960×600. A later launch puts
// the window back where it was, unless that place is no longer on a display.

export const INITIAL_WINDOW_WIDTH = 1280
export const INITIAL_WINDOW_HEIGHT = 800
export const MIN_WINDOW_WIDTH = 960
export const MIN_WINDOW_HEIGHT = 600

const MINIMUM_VISIBLE = 100

export interface WorkArea {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface WindowOrigin {
  readonly x: number
  readonly y: number
}

export interface WindowPlacement {
  readonly width: number
  readonly height: number
  readonly maximized: boolean
  readonly origin: WindowOrigin | null
}

interface SavedGeometry {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly maximized: boolean
}

export function firstLaunchPlacement(): WindowPlacement {
  return {
    width: INITIAL_WINDOW_WIDTH,
    height: INITIAL_WINDOW_HEIGHT,
    maximized: true,
    origin: null,
  }
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function parseSavedGeometry(raw: unknown): SavedGeometry | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const x = finite(record.x)
  const y = finite(record.y)
  const width = finite(record.width)
  const height = finite(record.height)
  if (x === null || y === null || width === null || height === null) return null
  if (typeof record.maximized !== 'boolean') return null
  return {
    x,
    y,
    width: Math.max(MIN_WINDOW_WIDTH, Math.round(width)),
    height: Math.max(MIN_WINDOW_HEIGHT, Math.round(height)),
    maximized: record.maximized,
  }
}

function visibleOn(bounds: SavedGeometry, area: WorkArea): boolean {
  const width = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x)
  const height =
    Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y)
  return width >= MINIMUM_VISIBLE && height >= MINIMUM_VISIBLE
}

export function placementFromSaved(
  saved: SavedGeometry | null,
  workAreas: ReadonlyArray<WorkArea>,
): WindowPlacement {
  if (saved === null || !workAreas.some((area) => visibleOn(saved, area))) {
    return firstLaunchPlacement()
  }
  return {
    width: saved.width,
    height: saved.height,
    maximized: saved.maximized,
    origin: { x: saved.x, y: saved.y },
  }
}

/** The placement for this launch: a saved window that is still on a display, or the first open. */
export function loadWindowPlacement(
  raw: string | null,
  workAreas: ReadonlyArray<WorkArea>,
): WindowPlacement {
  if (raw === null) return firstLaunchPlacement()
  try {
    return placementFromSaved(parseSavedGeometry(JSON.parse(raw)), workAreas)
  } catch {
    return firstLaunchPlacement()
  }
}
