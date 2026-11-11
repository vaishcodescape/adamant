// The line a drop would draw beside a repository group. Drag-to-reorder is deferred to P3, so
// this only paints when a caller already has an edge.
import { type ReactNode } from 'react'

export function SideTabGroupDropEdge(props: {
  readonly edge: 'top' | 'bottom'
  readonly variant: 'expanded' | 'collapsed'
}): ReactNode {
  return (
    <span
      aria-hidden
      data-drop-edge={props.edge}
      data-variant={props.variant}
      className={
        props.edge === 'top'
          ? 'pointer-events-none absolute inset-x-2 top-0 z-1 h-0.5 bg-primary'
          : 'pointer-events-none absolute inset-x-2 bottom-0 z-1 h-0.5 bg-primary'
      }
    />
  )
}
