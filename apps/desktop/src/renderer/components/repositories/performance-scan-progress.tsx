import { useEffect, useState, type ReactNode } from 'react'
import { Check, Minus, X } from 'lucide-react'
import { type PerformanceScan } from '@adamant/desktop-contract'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Skeleton } from '@/components/ui/skeleton'
import { WorkingShimmerText } from '@/components/ui/working-shimmer-text'
import {
  heartbeat,
  stepVerb,
  type AgentStep,
  type ScanActivity,
} from '@/lib/performance/scan-activity'
import { cn } from '@/lib/utils'

type AgentStatus = PerformanceScan['agents'][number]['status']

/**
 * The scan's three agents, shown while the orchestrator still has them as placeholders: it
 * creates the tasks a moment after the run starts, so the first poll can report none.
 */
const PLACEHOLDER_AGENTS: ReadonlyArray<string> = ['perf-hot-paths', 'perf-io', 'perf-ranker']

const STATUS_LABEL: Readonly<Record<AgentStatus, string>> = {
  waiting: 'Waiting',
  queued: 'Queued',
  running: 'Scanning',
  succeeded: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
}

/** The agent that waits for the others and merges their findings; the rail joins into it. */
const MERGING_AGENT = 'perf-ranker'

/**
 * A running performance scan, drawn from the scan the orchestrator reports (polled every few
 * seconds while it runs) and the steps its agents record: a bar with one segment per agent, and
 * each agent's row with its status, a heartbeat of its recent steps and, while it runs, the step
 * it took last. A rail joins the two scanners into the ranker, the way the workflow is built.
 * Nothing here invents progress - a segment fills only when its agent has finished, and every
 * moving part marks work that is genuinely under way.
 */
export function PerformanceScanProgress(props: {
  readonly scan: PerformanceScan
  readonly activity: ScanActivity
  readonly agentLabel: (name: string) => string
}): ReactNode {
  const { scan, activity } = props
  const agents: ReadonlyArray<{ readonly name: string; readonly status: AgentStatus }> =
    scan.agents.length > 0
      ? scan.agents
      : PLACEHOLDER_AGENTS.map((name, index) => ({
          name,
          status: index === 0 ? 'queued' : 'waiting',
        }))
  const merging = agents.at(-1)
  // The rail only draws the shape it knows: scanners above, the merging agent last.
  const piped = agents.length > 1 && merging?.name === MERGING_AGENT
  const now = useNow(agents.some((agent) => agent.status === 'running'))

  return (
    // Busy until the scan ends, so assistive tech treats the rows as still changing.
    <div className="flex flex-col gap-2" aria-busy data-testid="performance-scan-progress">
      <div className="flex h-1.5 gap-1" aria-hidden>
        {agents.map((agent) => (
          <ProgressSegment key={agent.name} status={agent.status} />
        ))}
      </div>
      <ul className="flex flex-col text-ui-xs" aria-label="Scan agents">
        {agents.map((agent, index) => {
          const steps = activity.agents[agent.name]
          const last = index === agents.length - 1
          return (
            <li
              key={agent.name}
              className={cn('relative', piped && 'pl-4')}
              data-status={agent.status}
              data-testid="performance-scan-agent"
            >
              {piped ? (
                <PipelineRail
                  place={index === 0 ? 'first' : last ? 'last' : 'middle'}
                  // Into the merger: lit once it has started on what the scanners handed over.
                  lit={
                    last
                      ? merging?.status === 'running' || merging?.status === 'succeeded'
                      : agent.status === 'succeeded'
                  }
                  flowing={merging?.status === 'running'}
                />
              ) : null}
              <div className="flex h-6 items-center gap-2 rounded-md px-1 transition-colors duration-300 in-data-[status=running]:bg-foreground/[0.04]">
                <AgentStatusIcon status={agent.status} />
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate transition-colors duration-300',
                    agent.status === 'running' || agent.status === 'succeeded'
                      ? 'text-foreground'
                      : 'text-muted-foreground',
                  )}
                >
                  {props.agentLabel(agent.name)}
                  {steps === undefined ? null : (
                    <span className="ml-1.5 text-muted-foreground tabular-nums">
                      · {String(steps.steps)} {steps.steps === 1 ? 'step' : 'steps'}
                    </span>
                  )}
                </span>
                {/* Only while it runs: a finished agent's window empties into a flat line that
                    reads as something wrong rather than something done. */}
                {steps === undefined || agent.status !== 'running' ? null : (
                  <Heartbeat ticks={steps.ticks} now={now} live={agent.status === 'running'} />
                )}
                {agent.status === 'running' ? (
                  <WorkingShimmerText className="w-14 shrink-0 text-right">
                    {STATUS_LABEL.running}
                  </WorkingShimmerText>
                ) : (
                  <span
                    className={cn(
                      'w-14 shrink-0 text-right',
                      agent.status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {STATUS_LABEL[agent.status]}
                  </span>
                )}
              </div>
              {agent.status === 'running' && steps?.last ? (
                <StepTicker key={steps.steps} step={steps.last} />
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The clock the heartbeat slides on: once a second while something runs, still otherwise. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!ticking) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [ticking])
  return now
}

/**
 * The workflow's shape beside the rows: a stub from each scanner into a shared rail that runs
 * down into the merging agent. A stub lights when its agent's work is done; while the merger runs,
 * the rail flows toward it (`.perf-pipeline-flow`, a still line under reduced motion). The stub
 * sits on the first line of the row, so a row grown by its ticker keeps the rail joined.
 */
function PipelineRail(props: {
  readonly place: 'first' | 'middle' | 'last'
  readonly lit: boolean
  readonly flowing: boolean
}): ReactNode {
  const { place } = props
  return (
    <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-4">
      <span
        className={cn(
          'absolute left-1.5 w-px',
          place === 'first' ? 'top-3 bottom-0' : place === 'last' ? 'top-0 h-3' : 'inset-y-0',
          props.flowing ? 'perf-pipeline-flow text-foreground/45' : 'bg-border',
        )}
      />
      <span
        className={cn(
          'absolute top-3 left-1.5 h-px w-2.5 transition-colors duration-500',
          props.lit ? 'bg-foreground/45' : 'bg-border',
        )}
      />
    </span>
  )
}

const HEARTBEAT_BARS = 14
const HEARTBEAT_WINDOW_MS = 42_000

/**
 * An agent's steps over the last 42 seconds, three seconds a bar, newest on the right. It slides
 * while the agent runs and stays as a still record once it is done.
 */
function Heartbeat(props: {
  readonly ticks: ReadonlyArray<number>
  readonly now: number
  readonly live: boolean
}): ReactNode {
  const counts = heartbeat(props.ticks, props.now, HEARTBEAT_BARS, HEARTBEAT_WINDOW_MS)
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${String(HEARTBEAT_BARS * 3)} 12`}
      className={cn(
        'h-3 w-[42px] shrink-0 transition-colors duration-500',
        props.live ? 'text-foreground/60' : 'text-foreground/25',
      )}
    >
      {counts.map((count, index) => {
        // One step is already a visible bar; three or more in a bucket fill it.
        const height = count === 0 ? 1 : 3 + Math.min(count, 3) * 3
        return (
          <rect
            key={index}
            x={index * 3}
            y={12 - height}
            width={2}
            height={height}
            rx={0.5}
            fill="currentColor"
            opacity={count === 0 ? 0.35 : 1}
          />
        )
      })}
    </svg>
  )
}

/**
 * The step a running agent took last, under its row. Keyed by the step count, so each new step
 * slides in over the one before.
 */
function StepTicker(props: { readonly step: AgentStep }): ReactNode {
  const { step } = props
  return (
    <p
      className={cn(
        'flex min-w-0 items-baseline gap-1.5 pr-1 pb-1 pl-7 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300',
        step.ok ? 'text-muted-foreground' : 'text-destructive',
      )}
      data-testid="performance-scan-step"
    >
      <span className="shrink-0">{stepVerb(step.tool)}</span>
      {step.detail === null ? null : (
        <span className="min-w-0 truncate font-mono text-[0.92em]">{step.detail}</span>
      )}
    </p>
  )
}

/**
 * One agent's share of the bar. Finished fills; running carries a travelling highlight (the
 * shared `.stream-syncing-sweep`, which becomes a still line under reduced motion); queued
 * breathes; waiting is an empty track.
 */
function ProgressSegment(props: { readonly status: AgentStatus }): ReactNode {
  const { status } = props
  return (
    <span
      className={cn(
        'relative flex-1 overflow-hidden rounded-full transition-colors duration-500',
        status === 'succeeded'
          ? 'bg-primary/70'
          : status === 'failed'
            ? 'bg-destructive/60'
            : status === 'queued'
              ? 'bg-foreground/10 motion-safe:animate-pulse'
              : status === 'running'
                ? 'bg-foreground/12'
                : 'bg-foreground/[0.07]',
      )}
    >
      {status === 'running' ? (
        // `foreground`, not `primary`: several dark presets make primary a near-grey that this
        // thin a bar cannot carry against its track.
        <span className="stream-syncing-sweep absolute inset-y-0 left-0 w-2/5 rounded-full bg-foreground/55" />
      ) : null}
    </span>
  )
}

function AgentStatusIcon(props: { readonly status: AgentStatus }): ReactNode {
  const slot = 'flex size-4 shrink-0 items-center justify-center'
  switch (props.status) {
    case 'running':
      return (
        <span className={cn(slot, 'text-primary')}>
          <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
        </span>
      )
    case 'queued':
      return (
        <span className={slot}>
          <span className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-pulse" />
        </span>
      )
    case 'waiting':
      return (
        <span className={slot}>
          <span className="size-2 rounded-full border border-muted-foreground/50" />
        </span>
      )
    case 'succeeded':
      return (
        // A short pop as the check lands, so an agent finishing is noticed without a toast.
        <span className={cn(slot, 'text-primary motion-safe:animate-in motion-safe:zoom-in-50')}>
          <Check className="size-3.5" aria-hidden />
        </span>
      )
    case 'failed':
      return (
        <span className={cn(slot, 'text-destructive')}>
          <X className="size-3.5" aria-hidden />
        </span>
      )
    case 'cancelled':
      return (
        <span className={cn(slot, 'text-muted-foreground')}>
          <Minus className="size-3.5" aria-hidden />
        </span>
      )
  }
}

/**
 * The scan's headline while it runs: the commit with a shimmer, the agents finished, and the
 * time since it started. The time ticks on its own once a second; it is kept out of the
 * caller's `role="status"` line so a screen reader is not read a new number every second.
 */
export function PerformanceScanHeadline(props: {
  readonly commit: string
  readonly done: number
  readonly total: number
  readonly startedAt: number | null
}): ReactNode {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <WorkingShimmerText className="shrink-0 font-medium">{`Scanning ${props.commit}`}</WorkingShimmerText>
      <span className="truncate">
        · {String(props.done)} of {String(props.total)} agents done
      </span>
      {props.startedAt === null ? null : <ElapsedTime since={props.startedAt} />}
    </span>
  )
}

function ElapsedTime(props: { readonly since: number }): ReactNode {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - props.since) / 1000))
  const label =
    seconds < 60
      ? `${String(seconds)}s`
      : `${String(Math.floor(seconds / 60))}m ${String(seconds % 60).padStart(2, '0')}s`
  return (
    <span aria-hidden className="ml-auto shrink-0 tabular-nums">
      {label}
    </span>
  )
}

/**
 * Where the findings will appear. They arrive together when the ranking agent finishes, so
 * until then three soft rows hold their place instead of an empty panel.
 */
export function PerformanceFindingsPlaceholder(props: { readonly label: string }): ReactNode {
  return (
    <div
      className="flex flex-col gap-2 px-2"
      aria-busy
      data-testid="performance-findings-placeholder"
    >
      <p className="text-ui-xs text-muted-foreground">{props.label}</p>
      {[0.85, 0.65, 0.75].map((width, index) => (
        <div key={index} className="flex items-center gap-2">
          <Skeleton className="size-3.5 shrink-0 rounded-sm" />
          <Skeleton className="h-3" style={{ width: `${String(width * 100)}%` }} />
        </div>
      ))}
    </div>
  )
}
