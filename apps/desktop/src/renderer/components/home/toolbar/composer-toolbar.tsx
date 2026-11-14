import { type ReactNode } from 'react'

interface ComposerToolbarProps {
  /** The mode's chips, in tab order. */
  readonly chips: ReactNode
  /** The send control. */
  readonly send: ReactNode
}

/** The row under the editor: chips at the left, Send at the right. */
export function ComposerToolbar(props: ComposerToolbarProps): ReactNode {
  return (
    // The chip track is minmax(0,1fr), not `auto`: an auto track's minimum is its content, so
    // a long repository name would push Send out of the card instead of truncating.
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 px-2.5 pt-1 pb-2.5">
      <div className="flex min-w-0 items-center gap-1">{props.chips}</div>
      <div className="flex min-w-0 items-center justify-end gap-1">{props.send}</div>
    </div>
  )
}
