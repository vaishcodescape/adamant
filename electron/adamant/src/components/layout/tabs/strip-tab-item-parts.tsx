// Ported from traycer clients/gui-app/src/components/layout/tabs/strip-tab-item-parts.tsx (MIT).
// The pin reading the menu retried on open is gone with task pinning.
import { useId, useState, type ReactElement, type ReactNode } from 'react'
import { useTitleBarDragSuppression } from '@/stores/layout/title-bar-drag-store'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { TabContextMenuContent } from '@/components/layout/tabs/tab-strip-context-menu'
import { type HeaderTab } from '@/stores/tabs/types'
import { type StripTabItem, type StripTabItemInput } from './use-strip-tab-item'

/** The tab's right-click (and long-press) menu around its trigger element. */
export function StripTabContextMenu(props: {
  readonly item: Pick<StripTabItem, 'displayTab' | 'canClose' | 'close'>
  readonly input: Pick<StripTabItemInput, 'canCloseOtherTabs' | 'onCloseOtherTabs'>
  readonly children: ReactElement
}): ReactNode {
  const { item, input } = props
  // Open over a title-bar drag region (the vertical strip's spacer, the
  // header row), the menu's items must receive their clicks and a click
  // outside must dismiss it, so the drag regions stand down while it is open.
  const [open, setOpen] = useState(false)
  useTitleBarDragSuppression(`tab-menu:${useId()}`, open)
  return (
    <ContextMenu modal={false} onOpenChange={setOpen}>
      <ContextMenuTrigger asChild>{props.children}</ContextMenuTrigger>
      <TabContextMenuContent
        tab={item.displayTab}
        canClose={item.canClose}
        canCloseOtherTabs={input.canCloseOtherTabs}
        onClose={item.close}
        onCloseOtherTabs={input.onCloseOtherTabs}
      />
    </ContextMenu>
  )
}

/**
 * The inline rename input. Render it only while `item.rename.isEditing`: the
 * caller owns that gate, so a visual that falls back to the label on a null
 * title control never receives an element that renders nothing. No Adamant tab
 * is renamed today (a heal is titled by its repository and commit), so the gate
 * never opens; the part stays for the surface that will.
 */
export function StripTabTitleInput(props: {
  readonly item: Pick<StripTabItem, 'rename'>
  readonly tab: HeaderTab
  readonly className: string
}): ReactNode {
  return (
    <input
      {...props.item.rename.inputProps}
      aria-label="Edit title"
      data-testid={`tab-title-input-${props.tab.kind}-${props.tab.id}`}
      className={props.className}
    />
  )
}
