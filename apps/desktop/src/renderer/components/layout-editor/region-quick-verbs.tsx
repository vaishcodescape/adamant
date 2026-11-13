import { useId, useState, type ReactNode } from 'react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useTitleBarDragSuppression } from '@/stores/layout/title-bar-drag-store'
import { type RegionId } from '@/stores/layout/layout-store'

export function LayoutRegionContextMenu(props: {
  readonly regionId: RegionId
  readonly children: ReactNode
}): ReactNode {
  return props.children
}

export function LayoutRegionContextMenuWithItems(props: {
  readonly regionId: RegionId
  readonly extraItems: ReactNode | null
  readonly children: ReactNode
}): ReactNode {
  const [open, setOpen] = useState(false)
  useTitleBarDragSuppression(`region-menu:${useId()}`, open)
  if (props.extraItems === null) return props.children
  return (
    <ContextMenu onOpenChange={setOpen}>
      <ContextMenuTrigger asChild>{props.children}</ContextMenuTrigger>
      <ContextMenuContent>{props.extraItems}</ContextMenuContent>
    </ContextMenu>
  )
}

export function LayoutClusterContextMenu(props: { readonly children: ReactNode }): ReactNode {
  return props.children
}
