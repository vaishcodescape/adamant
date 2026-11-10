// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/strip-section-detail.tsx
// (MIT). The second line of a Needs you row says what the heal waits on: a pull request to
// review (amber), or a failure (red, in Traycer's To review "Failed" drawing). The split pair's
// lines are gone with split panes.
import { type ReactNode } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { StripElapsedTime } from './strip-elapsed-time'
import { NEEDS_YOU_VERB, type NeedsYouRow } from './strip-sections'

/** Both lines' type: 12px, on the row's 16px line. */
const DETAIL_CLASS = 'flex min-w-0 items-center gap-1.5 text-ui-xs leading-4'
/**
 * The line's words fade at the edge, as the title above does, rather than end
 * in an ellipsis. The fade is the last 1.25rem of the text's own box, so the
 * box takes the room the line has (a "+N" after it sits at the line's end) and
 * short words leave the fade over empty space.
 */
const DETAIL_TEXT_CLASS = 'header-tab-title-text min-w-0 flex-1'

/** "Review pull request" under an amber dot, or "Failed" under a red cross. */
export function NeedsYouDetail(props: { readonly row: NeedsYouRow }): ReactNode {
  const { row } = props
  const verb = NEEDS_YOU_VERB[row.reason]
  const text = row.agentTitle === null ? verb : `${verb} · ${row.agentTitle}`
  const failed = row.reason === 'failed'
  return (
    <span
      data-testid="side-tab-section-detail"
      data-needs-you-reason={row.reason}
      className={cn(DETAIL_CLASS, failed ? 'text-muted-foreground' : 'text-warning-foreground')}
    >
      {failed ? (
        <X aria-hidden className="size-3 shrink-0 text-destructive" />
      ) : (
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
      )}
      <span className={DETAIL_TEXT_CLASS}>{text}</span>
      {row.count > 1 ? <span className="shrink-0 tabular-nums">+{row.count - 1}</span> : null}
    </span>
  )
}

/**
 * A Needs you time, wherever a row shows it: the wait since the review was
 * asked for in muted amber, the time since a failure muted. A row puts it at
 * the end of its title's line.
 */
export function SectionTime(props: {
  readonly since: number
  readonly needsYou: boolean
  /** Where the line places it. */
  readonly className: string | undefined
}): ReactNode {
  return (
    <StripElapsedTime
      since={props.since}
      className={cn(
        'text-ui-xs tabular-nums',
        props.needsYou ? 'text-warning-foreground/70' : 'text-muted-foreground',
        props.className,
      )}
      testId="side-tab-section-time"
    />
  )
}

/**
 * A rail tile's card for a Needs you heal: the title, the second line its row
 * would draw, and the wait or how long ago it failed.
 */
export function RailSectionCard(props: {
  readonly title: string
  readonly row: NeedsYouRow
}): ReactNode {
  const { row } = props
  const waiting = row.reason !== 'failed'
  return (
    <div data-testid="side-tab-hover-card-body" className="flex flex-col gap-1.5">
      <div className="text-ui-sm font-medium break-words text-foreground">{props.title}</div>
      <NeedsYouDetail row={row} />
      {row.createdAt === null ? null : (
        <div className="text-muted-foreground">
          {waiting ? 'Waiting ' : null}
          <StripElapsedTime
            since={row.createdAt}
            className="tabular-nums"
            testId="side-tab-hover-card-time"
          />
          {waiting ? null : ' ago'}
        </div>
      )}
    </div>
  )
}
