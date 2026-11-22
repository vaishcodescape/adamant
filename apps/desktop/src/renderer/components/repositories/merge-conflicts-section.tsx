// Conflicting pull requests on a repository's overview, and how far the agent that repairs each
// has got. The worker queues a conflict heal for every conflicting pull request it may touch, or
// for one a person asks about here; this reads those heals and requests back, so a row moves on
// as the heal does, with nothing kept here.
import { type ReactNode } from 'react'
import { Check, ExternalLink, GitMerge, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import {
  type RepositoryActivity,
  type RepositoryHealStatus,
  type RunSummary,
} from '@adamant/desktop-contract'
import { HEAL_TONE_CLASS, type HealTone } from '@/components/heals/heal-status'
import { Button } from '@/components/ui/button'
import { LivePulse } from '@/components/ui/live-pulse'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import {
  useConflictSettings,
  useRepositoryConflicts,
  useResolveConflict,
} from '@/hooks/api/use-conflicts'
import {
  conflictRepairOf,
  conflictRequestFor,
  type ConflictRepairState,
  type ConflictStage,
} from '@/lib/heals/conflict-repair'
import { cn } from '@/lib/utils'

type PullRequest = RepositoryActivity['pullRequests'][number]

/** Enough rows to see what is going on; the rest are counted, and GitHub lists them all. */
const SHOWN = 5

const STEPS = ['Detected', 'Agent resolving', 'Repair PR', 'Resolved'] as const

const STAGE_TONE: Readonly<Record<ConflictStage, HealTone>> = {
  waiting: 'quiet',
  stopped: 'quiet',
  manual: 'attention',
  queued: 'working',
  resolving: 'working',
  review: 'attention',
  resolved: 'success',
  failed: 'failure',
}

/** The current step's dot takes the stage's colour; done steps stay green. */
const DOT_CLASS: Readonly<Record<HealTone, string>> = {
  working: 'bg-info',
  attention: 'bg-warning',
  success: 'bg-success',
  failure: 'bg-destructive',
  quiet: 'bg-muted-foreground/60',
}

interface SectionProps {
  readonly repositoryId: string
  readonly pullRequests: readonly PullRequest[]
  readonly heals: readonly RunSummary[]
  readonly healing: RepositoryHealStatus | undefined
  readonly onOpenPull: (prNumber: number) => void
  readonly onOpenHeal: (runId: string) => void
}

export function MergeConflictsSection(props: SectionProps): ReactNode {
  // The requests and settings are only asked for when there is a conflict to show them on.
  if (props.pullRequests.length === 0) return null
  return <ConflictList {...props} />
}

function ConflictList(props: SectionProps): ReactNode {
  const settings = useConflictSettings(props.repositoryId)
  const requests = useRepositoryConflicts(props.repositoryId)
  const resolve = useResolveConflict(props.repositoryId)
  const autoResolve = settings.data?.autoResolve ?? null
  const rows = props.pullRequests.map((pr) => ({
    pr,
    state: conflictRepairOf(pr, props.heals, props.healing, {
      autoResolve,
      request: conflictRequestFor(pr, requests.data ?? []),
    }),
  }))
  // Asks an agent to resolve one pull request now, rather than on the next sync. The row then
  // shows the request, and the heal once the worker has queued it.
  const onResolve = (prNumber: number) =>
    resolve.mutate(
      { prNumber },
      { onError: (error) => toast.error(`Could not ask for a resolution: ${error.message}`) },
    )
  const working = rows.filter(
    (row) => row.state.stage === 'queued' || row.state.stage === 'resolving',
  ).length
  const ready = rows.filter((row) => row.state.stage === 'review').length
  const hidden = rows.length - SHOWN
  return (
    <section className="flex flex-col gap-1" data-testid="merge-conflicts">
      <div className="flex items-center justify-between gap-2 px-2">
        <h2 className="text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
          Merge conflicts
        </h2>
        <span className="text-ui-xs text-muted-foreground">
          {[
            `${String(rows.length)} open`,
            working > 0 ? `${String(working)} with an agent` : null,
            ready > 0 ? `${String(ready)} ready to review` : null,
          ]
            .filter((part) => part !== null)
            .join(' · ')}
        </span>
      </div>
      <ul className="flex flex-col gap-1">
        {rows.slice(0, SHOWN).map(({ pr, state }) => (
          <ConflictRow
            key={pr.number}
            pr={pr}
            state={state}
            onOpenPull={props.onOpenPull}
            onOpenHeal={props.onOpenHeal}
            onResolve={onResolve}
            resolving={resolve.isPending}
          />
        ))}
      </ul>
      {hidden > 0 ? (
        <p className="px-2 text-ui-xs text-muted-foreground">
          {`${String(hidden)} more ${hidden === 1 ? 'pull request' : 'pull requests'} with conflicts`}
        </p>
      ) : null}
    </section>
  )
}

function ConflictRow(props: {
  readonly pr: PullRequest
  readonly state: ConflictRepairState
  readonly onOpenPull: (prNumber: number) => void
  readonly onOpenHeal: (runId: string) => void
  readonly onResolve: (prNumber: number) => void
  /** A request is on its way to main; the buttons wait for it rather than send a second. */
  readonly resolving: boolean
}): ReactNode {
  const { pr, state } = props
  const tone = STAGE_TONE[state.stage]
  const { run } = state
  // A person can ask again when nothing is on it yet, or the last attempt failed.
  const canResolve = state.stage === 'waiting' || state.stage === 'failed'
  return (
    <li
      data-testid="merge-conflict-row"
      data-stage={state.stage}
      className="group flex min-w-0 flex-col gap-1.5 rounded-md border border-border/60 px-2 py-1.5 hover:bg-foreground/5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => props.onOpenPull(pr.number)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <GitMerge
            className={cn(
              'size-3.5 shrink-0',
              state.stage === 'resolved' ? 'text-success' : 'text-destructive',
            )}
            aria-hidden
          />
          <span className="shrink-0 text-muted-foreground">#{pr.number}</span>
          <span className="min-w-0 truncate">{pr.title}</span>
        </button>
        <span
          className={cn(
            'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-ui-xs font-medium whitespace-nowrap',
            HEAL_TONE_CLASS[tone],
          )}
        >
          {state.stage === 'resolving' ? (
            <LivePulse size="xs" tone="active" ariaLabel="In progress" className={undefined} />
          ) : (
            <span aria-hidden className="size-1.5 rounded-full bg-current" />
          )}
          {state.label}
        </span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-5.5">
        <span className="max-w-full truncate font-mono text-ui-xs text-muted-foreground">
          {pr.headBranch} → {pr.baseBranch}
        </span>
        <RepairSteps state={state} tone={tone} />
      </div>
      <div className="flex min-w-0 items-center gap-2 pl-5.5">
        <p className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">{state.detail}</p>
        <div className="flex shrink-0 items-center gap-1">
          {canResolve ? (
            <Button
              size="xs"
              variant="outline"
              disabled={props.resolving}
              onClick={() => props.onResolve(pr.number)}
              data-testid="merge-conflict-resolve"
            >
              <Sparkles />
              Resolve with agent
            </Button>
          ) : null}
          {run !== null ? (
            <Button size="xs" variant="ghost" onClick={() => props.onOpenHeal(run.id)}>
              View heal
            </Button>
          ) : null}
          {state.stage === 'review' && run?.prUrl ? (
            <Button asChild size="xs" variant="outline">
              <a href={run.prUrl} target="_blank" rel="noreferrer">
                <ExternalLink />
                Review repair
              </a>
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  )
}

/** Detected → agent resolving → repair PR → resolved, drawn as dots on a line. */
function RepairSteps(props: {
  readonly state: ConflictRepairState
  readonly tone: HealTone
}): ReactNode {
  const { step, stage } = props.state
  // Waiting, stopped or left to a person: only "Detected" has happened, and it is not a success.
  const idle = stage === 'waiting' || stage === 'stopped' || stage === 'manual'
  // The badge already names the stage; the step only needs saying when it adds something.
  const where = stage === 'failed' ? `Stopped at ${STEPS[step].toLowerCase()}` : STEPS[step]
  return (
    <div className="flex items-center gap-1.5">
      <ol
        className="flex items-center gap-1"
        aria-label={`Step ${String(step + 1)} of ${String(STEPS.length)}: ${STEPS[step]}`}
      >
        {STEPS.map((label, index) => {
          const done = index < step || (stage === 'resolved' && index === step)
          const current = index === step && !done
          return (
            <li key={label} className="flex items-center gap-1">
              {index > 0 ? (
                <span
                  aria-hidden
                  className={cn('h-px w-3', index <= step ? 'bg-success/70' : 'bg-border')}
                />
              ) : null}
              <TooltipWrapper label={label} side="top" sideOffset={undefined} align={undefined}>
                <span
                  className={cn(
                    'flex size-3 items-center justify-center rounded-full',
                    done
                      ? 'bg-success text-background'
                      : current
                        ? cn(DOT_CLASS[idle ? 'quiet' : props.tone], 'ring-2 ring-foreground/10')
                        : 'border border-border bg-transparent',
                  )}
                >
                  {done ? <Check className="size-2" strokeWidth={3} aria-hidden /> : null}
                </span>
              </TooltipWrapper>
            </li>
          )
        })}
      </ol>
      {where === props.state.label ? null : (
        <span aria-hidden className="text-ui-xs text-muted-foreground">
          {where}
        </span>
      )}
    </div>
  )
}
