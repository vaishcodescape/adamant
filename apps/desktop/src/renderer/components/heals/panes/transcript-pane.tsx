import { useEffect, useLayoutEffect, useRef, type ReactNode, type UIEvent } from 'react'
import {
  Ban,
  Bot,
  CircleCheck,
  CircleDot,
  CircleX,
  Dot,
  Eye,
  FileSearch,
  Flag,
  FlaskConical,
  GitMerge,
  GitPullRequest,
  Inbox,
  ListChecks,
  Microscope,
  OctagonX,
  PencilLine,
  Play,
  Stethoscope,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import {
  HealDuration,
  HealEventTime,
  HealLiveElapsed,
  HealStageGlyph,
} from '@/components/heals/heal-glyphs'
import {
  type HealClosingLine,
  type HealLineTone,
  type HealTimeline,
  type HealTimelineGroup,
  type HealTimelineRow,
  type HealWorkingLine,
} from '@/components/heals/heal-timeline'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { WorkingShimmerText } from '@/components/ui/working-shimmer-text'
import { cssEscape } from '@/lib/dom/css-escape'
import { cn } from '@/lib/utils'
import { useHealViewStore } from '@/stores/heals/heal-view-store'

interface HealTranscriptPaneProps {
  readonly runId: string
  readonly timeline: HealTimeline
}

// A Map, not an object: an event type is whatever the API sends.
const EVENT_ICONS: ReadonlyMap<string, LucideIcon> = new Map<string, LucideIcon>([
  ['run.queued', Inbox],
  ['run.started', Play],
  ['run.retrieved', FileSearch],
  ['run.diagnosing', Stethoscope],
  ['run.diagnosed', Stethoscope],
  ['run.investigated', Microscope],
  ['run.planning', ListChecks],
  ['run.planned', ListChecks],
  ['run.plan_updated', ListChecks],
  ['run.patching', PencilLine],
  ['run.patched', PencilLine],
  ['run.agent_tried', Wrench],
  ['run.sandboxing', FlaskConical],
  ['run.sandboxed', FlaskConical],
  ['run.attempt_failed', TriangleAlert],
  ['run.publishing', GitPullRequest],
  ['run.pr_opened', GitPullRequest],
  ['run.publish_failed', GitPullRequest],
  ['run.awaiting_review', Eye],
  ['run.awaiting_hitl', Eye],
  ['run.merged', GitMerge],
  ['run.merge_failed', GitMerge],
  ['run.deploy_recovered', CircleCheck],
  ['run.deploy_failed', TriangleAlert],
  ['run.gave_up', OctagonX],
  ['run.aborted', Ban],
  ['run.failed', CircleX],
  ['run.succeeded', CircleCheck],
  ['model.call', Bot],
  ['agent.run', Bot],
  ['agent.tool', Wrench],
])

const CLOSING_ICON: Readonly<Record<HealLineTone, LucideIcon>> = {
  success: GitMerge,
  attention: CircleDot,
  destructive: OctagonX,
  default: Flag,
}

const CLOSING_TONE_CLASS: Readonly<Record<HealLineTone, string>> = {
  success: 'text-success',
  attention: 'text-warning',
  destructive: 'text-destructive',
  default: 'text-muted-foreground',
}

// How close to the end still counts as "at the bottom": a wheel notch, not a pixel.
const PINNED_SLACK_PX = 24
// Room above a stage the sidebar scrolled to, so its header does not sit on the tab strip.
const REVEAL_MARGIN_PX = 12

function isAtBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= PINNED_SLACK_PX
}

/**
 * The heal as a transcript: its audit events under the stage they belong to, the working line
 * while the pipeline moves, and one closing line once it has stopped. It follows the newest row
 * only while the reader is already at the bottom.
 */
export function HealTranscriptPane(props: HealTranscriptPaneProps): ReactNode {
  const { runId, timeline } = props
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  // Starts pinned, so a heal opens on what it is doing now rather than on how it was queued.
  const pinnedRef = useRef(true)
  const reveal = useHealViewStore((state) => state.reveal)
  const clearReveal = useHealViewStore((state) => state.clearReveal)

  const rowCount = timeline.groups.reduce((count, group) => count + group.rows.length, 0)
  // Everything that makes the transcript taller: a row, a stage, the working or closing line.
  const tail = `${String(rowCount)}/${String(timeline.groups.length)}/${timeline.working?.verb ?? ''}/${timeline.closing?.text ?? ''}`

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (scroller === null || !pinnedRef.current) return
    scroller.scrollTop = scroller.scrollHeight
  }, [tail])

  useEffect(() => {
    if (reveal === null || reveal.runId !== runId || reveal.pane !== 'transcript') return
    const scroller = scrollerRef.current
    if (scroller === null) return
    const target = scroller.querySelector<HTMLElement>(
      `[data-stage-group="${cssEscape(reveal.target)}"]`,
    )
    if (target !== null) {
      // Measured against the scroller rather than `scrollIntoView`, which would also scroll
      // every clipped ancestor up to the window.
      scroller.scrollTop +=
        target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - REVEAL_MARGIN_PX
      pinnedRef.current = isAtBottom(scroller)
    }
    clearReveal(reveal.nonce)
  }, [reveal, runId, clearReveal])

  const handleScroll = (event: UIEvent<HTMLDivElement>): void => {
    pinnedRef.current = isAtBottom(event.currentTarget)
  }

  const working = timeline.working
  const showAttempts = timeline.attempts > 1
  return (
    <div
      ref={scrollerRef}
      onScroll={handleScroll}
      data-testid="heal-transcript"
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div
        role="log"
        aria-label="Transcript"
        className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-4 py-4"
      >
        {timeline.groups.map((group) => (
          <TranscriptGroup
            key={group.key}
            group={group}
            showAttempt={showAttempts}
            working={working !== null && working.groupKey === group.key ? working : null}
          />
        ))}
        {working !== null && working.groupKey === null ? (
          <WorkingLine working={working} timed />
        ) : null}
        {timeline.closing === null ? null : <ClosingLine closing={timeline.closing} />}
      </div>
    </div>
  )
}

function TranscriptGroup(props: {
  readonly group: HealTimelineGroup
  readonly showAttempt: boolean
  /** Set on the group the pipeline is in, which then ends with the working line. */
  readonly working: HealWorkingLine | null
}): ReactNode {
  const { group, working } = props
  return (
    <section
      data-stage-group={group.key}
      data-stage={group.stage}
      data-state={group.state}
      aria-label={group.title}
      className="text-ui-sm text-muted-foreground"
    >
      <div className="flex max-w-full items-center gap-1.5 overflow-hidden">
        <HealStageGlyph state={group.state} />
        <h2
          className={cn(
            'min-w-0 truncate font-sans text-ui-sm font-normal',
            group.state === 'running' && 'font-medium text-foreground',
          )}
        >
          {group.title}
        </h2>
        {props.showAttempt && group.attempt !== null ? (
          <span className="shrink-0 text-ui-xs text-muted-foreground/70">
            attempt {group.attempt}
          </span>
        ) : null}
        {group.state === 'running' && group.startedAt !== null ? (
          <HealLiveElapsed since={group.startedAt} />
        ) : (
          <HealDuration durationMs={group.durationMs} />
        )}
      </div>
      <div className="mt-0.5 ml-5 flex flex-col gap-0.5 border-l border-border/35 pl-3">
        {group.rows.map((row) => (
          <TranscriptRow key={row.id} row={row} />
        ))}
        {/* Untimed here: the group's header already counts how long the stage has run. */}
        {working === null ? null : <WorkingLine working={working} timed={false} />}
      </div>
    </section>
  )
}

/** An event's icon: its own, or a plain mark for one this build has never heard of. */
function eventIcon(eventType: string, failed: boolean, wraps: boolean): ReactNode {
  const Icon = EVENT_ICONS.get(eventType) ?? (failed ? TriangleAlert : Dot)
  return (
    <Icon
      aria-hidden
      className={cn(
        'size-3.5 shrink-0',
        !failed && 'text-muted-foreground/80',
        wraps && 'mt-[0.2rem]',
      )}
    />
  )
}

/**
 * A failure's reason, and a note such as why the sandbox is waiting, is the point of the row.
 * Those wrap. A short start or done line stays on one line.
 */
function rowWraps(row: HealTimelineRow): boolean {
  return row.tone === 'destructive' || row.phase === 'note'
}

/** One audit event: icon, its name in mono, a dot, what it says, how long it took, and when. */
function TranscriptRow(props: { readonly row: HealTimelineRow }): ReactNode {
  const { row } = props
  const failed = row.tone === 'destructive'
  const wraps = rowWraps(row)
  return (
    <div data-event-type={row.eventType} className="group/work-row">
      <div
        data-row-header=""
        className={cn(
          'flex min-w-0 gap-2 rounded-sm px-1 py-1 text-ui-sm',
          wraps ? 'items-start' : 'items-center',
          failed && 'text-destructive',
        )}
      >
        {eventIcon(row.eventType, failed, wraps)}
        <span
          className={cn(
            'shrink-0 font-mono text-code-sm font-medium',
            failed ? 'text-destructive' : 'text-foreground/85',
          )}
        >
          {row.eventType}
        </span>
        <span aria-hidden className="shrink-0 text-muted-foreground/40">
          ·
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 select-text',
            wraps ? 'break-words' : 'truncate',
            !failed && 'text-muted-foreground',
          )}
        >
          {row.summary}
        </span>
        {/* `mt-0.5` puts the smaller time on the first line of a reason that wrapped. */}
        <span className={cn('ml-auto flex shrink-0 items-center gap-1.5', wraps && 'mt-0.5')}>
          <HealDuration durationMs={row.durationMs} />
          <HealEventTime at={row.at} />
        </span>
      </div>
    </div>
  )
}

/** "Proving" in the working shimmer with the three pulsing dots after it. */
function WorkingLine(props: {
  readonly working: HealWorkingLine
  /** Whether the line carries its own elapsed counter. */
  readonly timed: boolean
}): ReactNode {
  const { working } = props
  const since = working.since === null ? Number.NaN : Date.parse(working.since)
  const origin = Number.isNaN(since) ? undefined : since
  return (
    <div
      data-testid="heal-run-indicator"
      className="flex w-fit items-center gap-1.5 py-1 text-ui-sm text-muted-foreground"
    >
      <span className="inline-flex items-baseline gap-1">
        {origin === undefined ? (
          <WorkingShimmerText className="text-ui-sm">{working.verb}</WorkingShimmerText>
        ) : (
          <WorkingShimmerText className="text-ui-sm" animationOrigin={origin}>
            {working.verb}
          </WorkingShimmerText>
        )}
        <AgentSpinningDots
          className={undefined}
          testId="heal-run-dots"
          variant="typing"
          animationOrigin={origin}
        />
      </span>
      {props.timed && working.since !== null ? <HealLiveElapsed since={working.since} /> : null}
    </div>
  )
}

function ClosingLine(props: { readonly closing: HealClosingLine }): ReactNode {
  const { closing } = props
  const Icon = CLOSING_ICON[closing.tone]
  return (
    <p
      data-testid="heal-closing-line"
      data-tone={closing.tone}
      className={cn(
        'flex items-start gap-1.5 py-1 text-ui-sm leading-5 select-text',
        CLOSING_TONE_CLASS[closing.tone],
      )}
    >
      <Icon aria-hidden className="mt-[0.2rem] size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{closing.text}</span>
    </p>
  )
}
