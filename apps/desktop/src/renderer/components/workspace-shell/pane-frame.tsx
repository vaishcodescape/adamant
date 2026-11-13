import { type ReactNode } from 'react'
import { useTabStripPlacement } from '@/components/layout/tabs/use-tab-strip-placement'
import { paneFrameClass } from '@/components/workspace-shell/pane-frame-class'
import { sideTabStripEdge } from '@/lib/layout/layout-arrangement'
import { useStatusBarVisible } from '@/lib/layout-overrides'

/** The bordered window the pane tabs open into. */
export function PaneFrame(props: { readonly children: ReactNode }): ReactNode {
  const tabEdge = sideTabStripEdge(useTabStripPlacement())
  const statusBar = useStatusBarVisible()
  return (
    <div data-pane-frame="" className={paneFrameClass({ tabEdge, statusBar })}>
      {props.children}
    </div>
  )
}
