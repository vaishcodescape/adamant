// Stub for traycer clients/gui-app/src/components/layout-editor/use-layout-region.ts (MIT). The
// layout editor (dropped) decorated each region of the chrome while a session was open; with no
// editor there is never a session, so no region is decorated or drawn as a ghost.
import { type RegionId } from '@/stores/layout/layout-store'

function noRef(_node: HTMLElement | null): void {}

export function useLayoutRegion(_input: { regionId: RegionId; instanceId: string | null }): {
  readonly ref: (node: HTMLElement | null) => void
  readonly editing: boolean
  readonly ghost: boolean
} {
  return { ref: noRef, editing: false, ghost: false }
}

export function useRegionGhost(_regionId: RegionId): boolean {
  return false
}
