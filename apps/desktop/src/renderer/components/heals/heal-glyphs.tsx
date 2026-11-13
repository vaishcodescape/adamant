import { useSyncExternalStore, type ReactNode } from 'react'
import { Check, CircleDashed, CircleDot, Minus, X } from 'lucide-react'
import { type SandboxVerdict } from '@adamant/desktop-contract'
import {
  HEAL_TONE_CLASS,
  SANDBOX_VERDICT_LABEL,
  sandboxVerdictTone,
} from '@/components/heals/heal-status'
import { formatHealDuration, type HealStageState } from '@/components/heals/heal-timeline'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { createSharedClock, formatFullTimestamp, useMessageTime } from '@/lib/relative-time'
import { cn } from '@/lib/utils'

const STAGE_STATE_LABEL: Readonly<Record<HealStageState, string>> = {
  done: 'Done',
  running: 'Running',
  review: 'Waiting for your review',
  failed: 'Failed',
  waiting: 'Not started',
  skipped: 'Skipped',
}

/** The style every duration and clock time in the heal view shares. */
export const HEAL_ELAPSED_CLASS = 'shrink-0 tabular-nums text-ui-xs text-muted-foreground/60'

function stageGlyph(state: HealStageState): ReactNode {
  switch (state) {
    case 'done':
      return <Check aria-hidden className="size-3.5 text-success" />
    case 'running':
      return (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      )
    case 'review':
      return <CircleDot aria-hidden className="size-3.5 text-warning" />
    case 'failed':
      return <X aria-hidden className="size-3.5 text-destructive" />
    case 'waiting':
      return <CircleDashed aria-hidden className="size-3.5 text-muted-foreground/50" />
    case 'skipped':
      return <Minus aria-hidden className="size-3.5 text-muted-foreground/40" />
  }
}

/** Where a stage stands, in an icon-sized track so the names beside a column of them line up. */
export function HealStageGlyph(props: { readonly state: HealStageState }): ReactNode {
  return (
    <span
      role="img"
      aria-label={STAGE_STATE_LABEL[props.state]}
      data-state={props.state}
      className="flex size-3.5 shrink-0 items-center justify-center"
    >
      {stageGlyph(props.state)}
    </span>
  )
}

/** A sandbox verdict in its role colour, shaped like `HealStatusBadge`. */
export function SandboxVerdictPill(props: { readonly verdict: SandboxVerdict }): ReactNode {
  return (
    <span
      data-verdict={props.verdict}
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-ui-xs font-medium whitespace-nowrap',
        HEAL_TONE_CLASS[sandboxVerdictTone(props.verdict)],
      )}
    >
      {SANDBOX_VERDICT_LABEL[props.verdict]}
    </span>
  )
}

/** A measured duration, or nothing when the run never recorded one. */
export function HealDuration(props: { readonly durationMs: number | null }): ReactNode {
  if (props.durationMs === null) return null
  return <span className={HEAL_ELAPSED_CLASS}>{formatHealDuration(props.durationMs)}</span>
}

// One second-resolution clock for every live counter in the heal view. It runs only while a
// counter is mounted, which is only while a heal is working.
const elapsedClock = createSharedClock(1_000)

/**
 * Time since `since`, ticking. Its own leaf, so the tick repaints this span and not the row or
 * the transcript around it.
 */
export function HealLiveElapsed(props: { readonly since: string }): ReactNode {
  const now = useSyncExternalStore(
    elapsedClock.subscribe,
    elapsedClock.sampledNow,
    elapsedClock.sampledNow,
  )
  const startedAt = Date.parse(props.since)
  if (Number.isNaN(startedAt)) return null
  // Never "<1s" on a counter: it reads as stuck until the first second lands.
  return (
    <span className={HEAL_ELAPSED_CLASS}>
      {formatHealDuration(Math.max(1000, now - startedAt))}
    </span>
  )
}

/** When something happened: the clock time, with the whole date behind a hover. */
export function HealEventTime(props: { readonly at: string }): ReactNode {
  const timestamp = Date.parse(props.at)
  const label = useMessageTime(timestamp)
  if (Number.isNaN(timestamp)) return null
  return (
    <TooltipWrapper label={formatFullTimestamp(timestamp)} side="top" sideOffset={4} align="end">
      <time dateTime={props.at} className={HEAL_ELAPSED_CLASS}>
        {label}
      </time>
    </TooltipWrapper>
  )
}
