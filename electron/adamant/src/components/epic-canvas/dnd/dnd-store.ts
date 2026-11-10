// Stub for traycer clients/gui-app/src/components/epic-canvas/dnd/dnd-store.ts (MIT). Traycer's
// store tracks every drag over the canvas and the strip (dropped: canvas; strip drag-to-reorder
// returns in P3 as a slim sortable). The strip's motion code reads it to stand down during a
// drag, so the stub answers the one thing that is always true here: nothing is being dragged.
import { create } from 'zustand'
import { type NotificationIndicatorState } from '@/stores/notifications/notification-indicator-state'
import { type HeaderTabAppearance, type HeaderTabKind } from '@/stores/tabs/types'

export interface HeaderTabDragGhost {
  readonly appearance: HeaderTabAppearance | null
  readonly indicatorState: NotificationIndicatorState
}

export interface HeaderTabDragData {
  readonly stripItemId: string
  readonly tabKind: HeaderTabKind
  readonly tabId: string
  readonly index: number
}

/** Where a group's chrome sits while a drag displaces it. */
export interface StripGroupPlacement {
  readonly groupId: string
  readonly lane: string | null
  readonly offset: number
  readonly grow: number
  readonly visible: boolean
}

export type StripDragState =
  | { readonly kind: 'reorder'; readonly joinsGroup: boolean; readonly groupId: string | null }
  | { readonly kind: 'pair' }

interface EpicDndState {
  readonly activeHeaderTab: HeaderTabDragData | null
  readonly headerStripDragState: StripDragState | null
  readonly headerStripGroupPlacements: ReadonlyArray<StripGroupPlacement>
}

export const useEpicDndStore = create<EpicDndState>(() => ({
  activeHeaderTab: null,
  headerStripDragState: null,
  headerStripGroupPlacements: [],
}))

const NO_OFFSETS: ReadonlyMap<string, number> = new Map()

export function useActiveHeaderTab(): HeaderTabDragData | null {
  return null
}

export function useActiveHeaderTabGhost(): HeaderTabDragGhost | null {
  return null
}

export function useHeaderStripDropIndex(): number | null {
  return null
}

export function useHeaderStripOffsets(): ReadonlyMap<string, number> {
  return NO_OFFSETS
}

export function useHeaderStripDragState(): StripDragState | null {
  return null
}

export function useHeaderStripDropGroupId(): string | null {
  return null
}

export function useHeaderStripJoinsGroup(_groupId: string): boolean {
  return false
}

export function useHeaderStripGroupPlacement(
  _groupId: string,
  _lane: string | null,
): StripGroupPlacement | null {
  return null
}

export function useTopLevelStripPairPreview(_tabKey: string): 'left' | 'right' | null {
  return null
}
