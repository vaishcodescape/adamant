// Stands in for traycer clients/gui-app/src/lib/layout-overrides.ts (MIT): the read hooks the
// chrome uses, over Adamant's slim layout store. Traycer layers the layout editor's live
// previews on top of the stored values (dropped: layout editor), so these read the store alone.
import { useMemo } from 'react'
import {
  type BarPlacement,
  type BarRegionId,
  type LayoutArrangement,
} from '@/lib/layout/layout-arrangement'
import { type ReadingDensity } from '@/lib/layout/reading-density'
import { useLayoutStore, type LayoutValues, type RegionId } from '@/stores/layout/layout-store'

export function useRegionValues<K extends RegionId>(regionId: K): LayoutValues[K] {
  return useLayoutStore((state) => state.values[regionId])
}

export function useRegionShown(regionId: RegionId): boolean {
  return useLayoutStore((state) => state.values[regionId].shown === 'shown')
}

export function useRegionDensity(regionId: 'usageLimits' | 'resourceMonitor'): ReadingDensity {
  return useLayoutStore((state) => state.values[regionId].density)
}

/** One arrangement field, subscribed to exactly that field. */
export function useArrangementValue<Key extends keyof LayoutArrangement>(
  key: Key,
): LayoutArrangement[Key] {
  return useLayoutStore((state) => state.arrangement[key])
}

export function useBarPlacements(): Readonly<Record<BarRegionId, BarPlacement>> {
  const usageHost = useArrangementValue('usageHost')
  const usageSide = useArrangementValue('usageSide')
  const resourceHost = useArrangementValue('resourceHost')
  const resourceSide = useArrangementValue('resourceSide')
  return useMemo(
    () => ({
      usageLimits: { host: usageHost, side: usageSide },
      resourceMonitor: { host: resourceHost, side: resourceSide },
    }),
    [usageHost, usageSide, resourceHost, resourceSide],
  )
}

export function useBarPlacement(region: BarRegionId): BarPlacement {
  return useBarPlacements()[region]
}

/** The status bar is drawn while it hosts a reading that is switched on. */
export function useStatusBarVisible(): boolean {
  const usageHost = useArrangementValue('usageHost')
  const resourceHost = useArrangementValue('resourceHost')
  const usageShown = useRegionShown('usageLimits')
  const resourcesShown = useRegionShown('resourceMonitor')
  return (
    (usageHost === 'status-bar' && usageShown) || (resourceHost === 'status-bar' && resourcesShown)
  )
}
