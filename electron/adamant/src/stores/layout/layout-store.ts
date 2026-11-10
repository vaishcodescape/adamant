// Stands in for traycer clients/gui-app/src/stores/layout/layout-store.ts (MIT). Traycer's store
// holds the layout editor's presets, per-region value bags and snapshots (dropped: layout
// editor). Adamant keeps the arrangement and the three region switches the chrome reads, with
// the same `setArrangement` / `setRegionValues` shape so the ported callers stay as written.
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import {
  DEFAULT_ARRANGEMENT,
  normalizeArrangement,
  type LayoutArrangement,
} from '@/lib/layout/layout-arrangement'
import { type ReadingDensity } from '@/lib/layout/reading-density'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'

export type RegionShown = 'shown' | 'hidden'

export interface LayoutValues {
  readonly homeTab: { readonly shown: RegionShown }
  readonly usageLimits: { readonly shown: RegionShown; readonly density: ReadingDensity }
  readonly resourceMonitor: { readonly shown: RegionShown; readonly density: ReadingDensity }
}

export type RegionId = keyof LayoutValues

export const DEFAULT_LAYOUT_VALUES: LayoutValues = {
  homeTab: { shown: 'shown' },
  usageLimits: { shown: 'shown', density: 'auto' },
  resourceMonitor: { shown: 'shown', density: 'auto' },
}

export interface LayoutStoreState {
  readonly arrangement: LayoutArrangement
  readonly values: LayoutValues
  readonly setRegionValues: <K extends RegionId>(region: K, patch: Partial<LayoutValues[K]>) => void
  readonly setArrangement: (arrangement: LayoutArrangement) => void
}

function normalizeValues(value: unknown): LayoutValues {
  const raw = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  const shown = (region: unknown): RegionShown =>
    typeof region === 'object' &&
    region !== null &&
    (region as { shown?: unknown }).shown === 'hidden'
      ? 'hidden'
      : 'shown'
  const density = (region: unknown): ReadingDensity => {
    const d =
      typeof region === 'object' && region !== null
        ? (region as { density?: unknown }).density
        : null
    return d === 'compact' || d === 'detailed' ? d : 'auto'
  }
  return {
    homeTab: { shown: shown(raw.homeTab) },
    usageLimits: { shown: shown(raw.usageLimits), density: density(raw.usageLimits) },
    resourceMonitor: { shown: shown(raw.resourceMonitor), density: density(raw.resourceMonitor) },
  }
}

export const useLayoutStore = create<LayoutStoreState>()(
  persist(
    (set) => ({
      arrangement: DEFAULT_ARRANGEMENT,
      values: DEFAULT_LAYOUT_VALUES,
      setRegionValues: (region, patch) => {
        set((state) => ({
          values: { ...state.values, [region]: { ...state.values[region], ...patch } },
        }))
      },
      setArrangement: (arrangement) => {
        set({ arrangement: normalizeArrangement(arrangement) })
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.layout)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ arrangement: state.arrangement, values: state.values }),
      merge: (persisted, current) => {
        const raw =
          typeof persisted === 'object' && persisted !== null
            ? (persisted as Record<string, unknown>)
            : {}
        return {
          ...current,
          arrangement: normalizeArrangement(raw.arrangement),
          values: normalizeValues(raw.values),
        }
      },
    },
  ),
)

export function isHomeTabEnabled(): boolean {
  return useLayoutStore.getState().values.homeTab.shown === 'shown'
}
