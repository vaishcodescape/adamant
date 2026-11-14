import { type EdgeSide } from '@/lib/layout/layout-arrangement'
import { cn } from '@/lib/utils'

/**
 * The pane's own border. One line per edge: the frame draws the box, and it
 * leaves off a side that something else already draws. Tabs on the right are
 * the surface's seam, so a second line there would sit on the tab's join. The
 * status bar draws `border-t` directly under the surface, so the frame leaves
 * that edge off too. The pane tabs sit inside this box; their own lines are
 * the separators between tabs, not a second copy of the frame.
 */
export function paneFrameClass(options: {
  readonly tabEdge: EdgeSide | null
  readonly statusBar: boolean
}): string {
  return cn(
    'flex h-full min-h-0 min-w-0 flex-1 flex-col border border-canvas-border/70 max-md:border-0',
    options.tabEdge === 'right' && 'md:border-e-0',
    options.statusBar && 'md:border-b-0',
  )
}
