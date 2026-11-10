// Stands in for traycer clients/gui-app/src/lib/layout/layout-arrangement.ts (MIT). Traycer's
// arrangement is the layout editor's whole model (dock, toolbars, rail, minimap, per-provider
// limits); the editor is dropped, so Adamant keeps the fields the chrome reads: where the tabs
// draw, where the two status readings sit, and the status bar toggle. The functions below are
// Traycer's, unchanged.

export type BarHost = 'status-bar' | 'header'

export type EdgeSide = 'left' | 'right'

/** Where the header tabs draw: across the top, or as a vertical strip at an edge. */
export type TabStripPlacement = 'top' | EdgeSide

export type TaskTabLayout = 'scroll' | 'shrink'

/**
 * The two readings a bar can host. `usageLimits` is the provider usage cluster (empty until
 * Providers land); `resourceMonitor` is the slot Adamant's API and worker segment takes.
 */
export type BarRegionId = 'usageLimits' | 'resourceMonitor'

export const BAR_REGION_IDS: ReadonlyArray<BarRegionId> = ['usageLimits', 'resourceMonitor']

export interface BarPlacement {
  readonly host: BarHost
  readonly side: EdgeSide
}

export interface LayoutArrangement {
  readonly usageHost: BarHost
  readonly usageSide: EdgeSide
  readonly resourceHost: BarHost
  readonly resourceSide: EdgeSide
  /** Which readings "Toggle status bar" last sent up, so the next press brings those back. */
  readonly statusBarParked: ReadonlyArray<BarRegionId>
  readonly tabStripPlacement: TabStripPlacement
  readonly sidebarSide: EdgeSide
  readonly taskTabLayout: TaskTabLayout
  /** Providers whose usage reading is hidden; providers land in P2d. */
  readonly hiddenProviders: ReadonlyArray<string>
}

export const DEFAULT_ARRANGEMENT: LayoutArrangement = {
  usageHost: 'status-bar',
  usageSide: 'left',
  resourceHost: 'status-bar',
  resourceSide: 'right',
  statusBarParked: [],
  // Traycer ships the side strip at the left.
  tabStripPlacement: 'left',
  sidebarSide: 'left',
  taskTabLayout: 'scroll',
  hiddenProviders: [],
}

export function barPlacement(arrangement: LayoutArrangement, region: BarRegionId): BarPlacement {
  return region === 'usageLimits'
    ? { host: arrangement.usageHost, side: arrangement.usageSide }
    : { host: arrangement.resourceHost, side: arrangement.resourceSide }
}

export function withBarHost(
  arrangement: LayoutArrangement,
  region: BarRegionId,
  host: BarHost,
): LayoutArrangement {
  return region === 'usageLimits'
    ? { ...arrangement, usageHost: host }
    : { ...arrangement, resourceHost: host }
}

export function barClusterRegionsAt(
  placements: Readonly<Record<BarRegionId, BarPlacement>>,
  host: BarHost,
  side: EdgeSide,
): ReadonlyArray<BarRegionId> {
  return BAR_REGION_IDS.filter(
    (region) => placements[region].host === host && placements[region].side === side,
  )
}

function barRegionsIn(arrangement: LayoutArrangement, host: BarHost): ReadonlyArray<BarRegionId> {
  return BAR_REGION_IDS.filter((region) => barPlacement(arrangement, region).host === host)
}

function movedToBar(
  arrangement: LayoutArrangement,
  regions: ReadonlyArray<BarRegionId>,
  host: BarHost,
): LayoutArrangement {
  return regions.reduce((current, region) => withBarHost(current, region, host), arrangement)
}

export function toggleStatusBarSurface(arrangement: LayoutArrangement): LayoutArrangement {
  const inStrip = barRegionsIn(arrangement, 'status-bar')
  if (inStrip.length > 0) {
    return { ...movedToBar(arrangement, inStrip, 'header'), statusBarParked: inStrip }
  }
  const returning =
    arrangement.statusBarParked.length > 0 ? arrangement.statusBarParked : BAR_REGION_IDS
  return { ...movedToBar(arrangement, returning, 'status-bar'), statusBarParked: [] }
}

export function sideTabStripEdge(placement: TabStripPlacement): EdgeSide | null {
  return placement === 'top' ? null : placement
}

export function toggleVerticalTabs(placement: TabStripPlacement): TabStripPlacement {
  return placement === 'top' ? 'left' : 'top'
}

const PLACEMENTS: ReadonlyArray<TabStripPlacement> = ['top', 'left', 'right']
const HOSTS: ReadonlyArray<BarHost> = ['status-bar', 'header']
const SIDES: ReadonlyArray<EdgeSide> = ['left', 'right']

function pick<T extends string>(value: unknown, allowed: ReadonlyArray<T>, fallback: T): T {
  return allowed.find((candidate) => candidate === value) ?? fallback
}

/** A persisted arrangement, field by field; anything unreadable takes the shipped value. */
export function normalizeArrangement(value: unknown): LayoutArrangement {
  const raw = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const d = DEFAULT_ARRANGEMENT
  return {
    usageHost: pick(raw.usageHost, HOSTS, d.usageHost),
    usageSide: pick(raw.usageSide, SIDES, d.usageSide),
    resourceHost: pick(raw.resourceHost, HOSTS, d.resourceHost),
    resourceSide: pick(raw.resourceSide, SIDES, d.resourceSide),
    statusBarParked: Array.isArray(raw.statusBarParked)
      ? BAR_REGION_IDS.filter((region) => (raw.statusBarParked as unknown[]).includes(region))
      : d.statusBarParked,
    tabStripPlacement: pick(raw.tabStripPlacement, PLACEMENTS, d.tabStripPlacement),
    sidebarSide: pick(raw.sidebarSide, SIDES, d.sidebarSide),
    taskTabLayout: pick(raw.taskTabLayout, ['scroll', 'shrink'] as const, d.taskTabLayout),
    hiddenProviders: Array.isArray(raw.hiddenProviders)
      ? raw.hiddenProviders.filter((id): id is string => typeof id === 'string')
      : d.hiddenProviders,
  }
}
