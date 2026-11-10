// Stub for traycer clients/gui-app/src/components/layout-editor/ghost-region.tsx (MIT): a hidden
// region's preview while the layout editor (dropped) is open. There is never an editor session.
import { type ReactNode } from 'react'
import { type RegionId } from '@/stores/layout/layout-store'

export function GhostRegion(_props: { readonly regionId: RegionId }): ReactNode {
  return null
}

export function GhostRegionPicture(_props: { readonly regionId: RegionId }): ReactNode {
  return null
}
