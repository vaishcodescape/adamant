// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-strip-item.tsx (MIT).
// Split pairs have no side-strip UI, and a heal nests no agent rows. A stored split draws its
// focused side as one row until the split data is unused.
import { memo, useCallback, useRef, useState, type ReactNode } from 'react'
import * as m from 'motion/react-m'
import { useAppearanceHeaderStripItem, type HeaderStripItem } from '@/stores/tabs/use-header-tabs'
import { type HeaderTab } from '@/stores/tabs/types'
import { useHeaderTabDisplacementTransition } from '../tab-chrome-tokens'
import { useStripTabItem } from '../use-strip-tab-item'
import { useStripItemDisplacement } from '../use-strip-item-displacement'
import { stripTabItemInputOf, type SideStripItemProps } from './side-strip-item-input'
import { SideStripTabRow } from './side-strip-tab-row'
import { memberRowOf } from './strip-sections'
import { useSideTabJoin } from './side-tab-join'

/** One strip item. A stored split draws the focused side. */
export const SideStripItem = memo(function SideStripItem(props: SideStripItemProps): ReactNode {
  const item = useAppearanceHeaderStripItem(props.itemId)
  const tab = item === null ? null : tabOf(item)
  if (tab === null) return null
  return <SideTabItem {...props} tab={tab} />
})

function tabOf(item: HeaderStripItem): HeaderTab | null {
  if (item.kind === 'tab') return item.tab
  const side = item.focusedSide === 'left' ? item.left : item.right
  return side.kind === 'tab' ? side.tab : null
}

/** A lone tab: its frame, displaced along y, around its row. */
function SideTabItem(props: SideStripItemProps & { readonly tab: HeaderTab }): ReactNode {
  const transition = useHeaderTabDisplacementTransition()
  const frameRef = useRef<HTMLDivElement | null>(null)
  const y = useStripItemDisplacement({
    nodeRef: frameRef,
    offset: props.offset,
    transition,
  })
  const input = stripTabItemInputOf(
    {
      tab: props.tab,
      index: props.memberOffset,
      isActive: props.isActive,
    },
    props.handlers,
  )
  const { rootRef, ...item } = useStripTabItem(input)
  const [rowNode, setRowNode] = useState<HTMLDivElement | null>(null)
  const bindRow = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef(node)
      setRowNode(node)
    },
    [rootRef],
  )
  const joined = useSideTabJoin(props.isActive && !item.isDragging, rowNode, props.tab)
  const section = memberRowOf(props.members, props.tab)
  return (
    <m.div
      ref={frameRef}
      initial={false}
      animate={{ opacity: item.isDragging ? 0 : 1 }}
      style={{ y }}
      transition={transition}
      data-strip-item-id={props.itemId}
      data-strip-lane={props.lane ?? undefined}
      className="relative flex flex-col"
    >
      <SideStripTabRow
        item={item}
        rootRef={bindRow}
        input={input}
        variant={props.variant}
        shape="row"
        inBlock={props.inBlock}
        dropIndicator={props.dropIndicator}
        joined={joined}
        section={section}
      />
    </m.div>
  )
}
