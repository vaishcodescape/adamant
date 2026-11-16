import { useEffect, useState, type ReactNode } from 'react'
import { Check, Minus, X } from 'lucide-react'
import { type PerformanceScan } from '@adamant/desktop-contract'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Skeleton } from '@/components/ui/skeleton'
import { WorkingShimmerText } from '@/components/ui/working-shimmer-text'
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

/**
 * A running performance scan, drawn from the scan the orchestrator reports (polled every few
 * seconds while it runs): a bar with one segment per agent, each agent's row with a live status,
 * and how long the scan has been going. Nothing here invents progress - a segment fills only
 * when its agent has finished, and the moving parts mark work that is genuinely under way.
 */
export function PerformanceScanProgress(props: {
  readonly scan: PerformanceScan
  readonly agentLabel: (name: string) => string
}): ReactNode {
  const { scan } = props
  const agents: ReadonlyArray<{ readonly name: string; readonly status: AgentStatus }> =
    scan.agents.length > 0
      ? scan.agents
      : PLACEHOLDER_AGENTS.map((name, index) => ({
          name,
          status: index === 0 ? 'queued' : 'waiting',
        }))

  return (
    // Busy until the scan ends, so assistive tech treats the rows as still changing.
    <div className="flex flex-col gap-2" aria-busy data-testid="performance-scan-progress">
      <div className="flex h-1.5 gap-1" aria-hidden>
        {agents.map((agent) => (
          <ProgressSegment key={agent.name} status={agent.status} />
        ))}
      </div>
      <ul className="flex flex-col gap-0.5 text-ui-xs" aria-label="Scan agents">
        {agents.map((agent) => (
          <li
            key={agent.name}
            className="flex h-6 items-center gap-2 rounded-md px-1 transition-colors duration-300 data-[status=running]:bg-foreground/[0.04]"
            data-status={agent.status}
            data-testid="performance-scan-agent"
          >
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
            </span>
            {agent.status === 'running' ? (
              <WorkingShimmerText className="shrink-0">{STATUS_LABEL.running}</WorkingShimmerText>
            ) : (
              <span
                className={cn(
                  'shrink-0',
                  agent.status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {STATUS_LABEL[agent.status]}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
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
