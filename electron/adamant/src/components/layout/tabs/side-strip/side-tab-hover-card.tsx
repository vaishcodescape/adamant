// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-tab-hover-card.tsx (MIT)
import { type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { type SideTabLiveAgents } from './agent-meter'
import { sideTabAgentCounts } from './side-tab-live-agents'
import { RAIL_BADGE_TONE, type RailBadgeKind } from './rail-badge-kind'
import {
  PARTIAL_ACTIVITY_NOTICE,
  UNKNOWN_ACTIVITY_TITLE,
} from '@/components/notifications/notification-indicator-icon'
import { StatusGlyph } from '@/components/notifications/status-glyph'
import { UnknownActivityGlyph } from '@/components/notifications/unknown-activity-glyph'

/**
 * The state line's words: short, since they sit under the task's own title.
 * The icon and any accessible name come from the tone.
 */
const HOVER_CARD_STATE_TEXT: Readonly<Record<RailBadgeKind, string>> = {
  approval: 'Needs approval',
  reply: 'Needs a reply',
  failed: 'Failed',
  unread: 'Done, unread',
}

/**
 * A strip row's or rail tile's hover card: the title, a state line (the
 * waiting reason first), the live-agent counts and, for an epic this window
 * holds a live session for, the working agents by name. A cold epic shows the
 * counts only, never invented rows. Mounted only while the card is open, so a
 * closed row subscribes to nothing here.
 *
 * Only the agent rows draw a running or background glyph (G5): the counts are
 * plain text, so one running agent never reads as two spinners. An attention
 * state keeps its glyph and words, since no agent row shows it.
 *
 * Under `unserved` coverage (a known machine the plane does not reach) an
 * empty count is not idleness: the state line says the status is unknown, and
 * a positive count carries the notice that more may be running out of view.
 * `indeterminate` keeps the plain reading, because "nothing is answering" is
 * the connection pill's to say, once.
 */
export function SideTabHoverCardBody(props: {
  readonly title: string
  readonly badge: RailBadgeKind | null
  readonly agents: SideTabLiveAgents
}): ReactNode {
  const counts = sideTabAgentCounts(props.agents)
  const unserved = props.agents.coverage === 'unserved'
  const unknown = unserved && props.badge === null && counts === null
  return (
    <div data-testid="side-tab-hover-card-body" className="flex flex-col gap-2">
      <div className="text-ui-sm font-medium break-words text-foreground">{props.title}</div>
      <div
        data-testid="side-tab-hover-card-state"
        className="flex items-center gap-1.5 text-muted-foreground"
      >
        <HoverCardState badge={props.badge} unknown={unknown} idle={counts === null} />
        {counts === null ? null : (
          <span
            data-testid="side-tab-hover-card-counts"
            className={cn('tabular-nums', props.badge !== null && 'ms-auto')}
          >
            {counts}
          </span>
        )}
      </div>
      {unserved && !unknown ? (
        <div data-testid="side-tab-hover-card-partial" className="text-muted-foreground">
          {PARTIAL_ACTIVITY_NOTICE}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The state line's lead: what needs the user, else unknown, else "Idle" - and
 * nothing when agents are working, whose plain counts follow.
 */
function HoverCardState(props: {
  readonly badge: RailBadgeKind | null
  readonly unknown: boolean
  readonly idle: boolean
}): ReactNode {
  if (props.badge !== null) {
    return (
      <>
        <StatusGlyph
          status={RAIL_BADGE_TONE[props.badge]}
          className="size-3.5"
          testId={undefined}
          label={null}
        />
        <span>{HOVER_CARD_STATE_TEXT[props.badge]}</span>
      </>
    )
  }
  if (props.unknown) {
    return (
      <>
        {/* The sentence wraps: the glyph keeps its size and sits on the
            first line, one line box tall, not centred on the whole block. */}
        <span className="flex h-lh shrink-0 items-center self-start">
          <UnknownActivityGlyph testId="side-tab-hover-card-unknown" />
        </span>
        <span>{UNKNOWN_ACTIVITY_TITLE}</span>
      </>
    )
  }
  return props.idle ? <span>Idle</span> : null
}
