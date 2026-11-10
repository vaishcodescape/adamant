// Stands in for traycer clients/gui-app/src/components/layout-editor/region-quick-verbs.tsx (MIT).
// Traycer gives every piece of chrome a right-click menu of layout verbs (show, hide, move) plus a
// door into the layout editor (dropped). Adamant keeps the menu only where the chrome adds items
// of its own (the Home tab's placement toggle); elsewhere the chrome renders as it is.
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
