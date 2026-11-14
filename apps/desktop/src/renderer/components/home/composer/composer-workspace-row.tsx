import { type ReactNode } from 'react'

interface ComposerWorkspaceRowProps {
  /** The workspace control to show under the card, or null for none. */
  readonly workspaceSlot: ReactNode
}

export function ComposerWorkspaceRow(props: ComposerWorkspaceRowProps): ReactNode {
  const slot = props.workspaceSlot
  // Nothing to lay out must be no row at all: an empty one would still take the column's gap.
  if (slot === null || slot === undefined || slot === false) return null
  return (
    <div
      data-testid="composer-workspace-row"
      className="flex min-w-0 flex-wrap items-center justify-between gap-2"
    >
      <div className="min-w-0">{slot}</div>
    </div>
  )
}
