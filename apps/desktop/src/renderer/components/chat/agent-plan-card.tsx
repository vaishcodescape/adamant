import { useState, type ReactNode } from 'react'
import { Check, CircleDashed, FileDiff, ListTree, Play, Square, X } from 'lucide-react'
import { type AgentPlanTask, type AgentTaskStatus } from '@adamant/desktop-contract'
import { MarkdownText } from '@/components/chat/markdown-text'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { useAgentTasks } from '@/hooks/use-agent-tasks'
import { cn } from '@/lib/utils'

const STATUS_LABEL: Readonly<Record<AgentTaskStatus['status'], string>> = {
  waiting: 'Waiting for another task',
  queued: 'Queued',
  running: 'Working',
  succeeded: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
}

function StatusIcon(props: { readonly status: AgentTaskStatus['status'] }): ReactNode {
  switch (props.status) {
    case 'running':
      return <MutedAgentSpinner />
    case 'succeeded':
      return <Check aria-hidden className="size-3.5 text-success" />
    case 'failed':
    case 'cancelled':
      return <X aria-hidden className="size-3.5 text-destructive" />
    default:
      return <CircleDashed aria-hidden className="size-3.5 text-muted-foreground" />
  }
}

/** The unticked tasks and every task that waits on one of them: none of these will run. */
function leftOut(plan: readonly AgentPlanTask[], unticked: ReadonlySet<string>): Set<string> {
  const out = new Set(unticked)
  let grew = true
  while (grew) {
    grew = false
    for (const task of plan) {
      if (!out.has(task.name) && task.dependsOn.some((name) => out.has(name))) {
        out.add(task.name)
        grew = true
      }
    }
  }
  return out
}

function filesIn(patch: string): number {
  return patch.split('\n').filter((line) => line.startsWith('diff --git ')).length
}

/**
 * A split the agent proposed, as a card: what each task will do, and a button that runs them all
 * at once. Once confirmed it follows each task, in its own worktree, to its own answer.
 */
export function AgentPlanCard(props: {
  readonly folder: string
  readonly messageId: string
  readonly plan: readonly AgentPlanTask[]
}): ReactNode {
  const { run, error, running, start, stop } = useAgentTasks(props.folder, props.messageId)
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(() => new Set())
  const [review, setReview] = useState(true)
  const planned = new Set(props.plan.map((task) => task.name))
  // The review is the one task of the run that the plan did not propose.
  const reviewTask = run?.tasks.find((task) => !planned.has(task.name)) ?? null
  const statusOf = (name: string): AgentTaskStatus | undefined =>
    run?.tasks.find((task) => task.name === name)
  const skipped = leftOut(props.plan, unticked)
  const kept = props.plan.length - skipped.size
  const toggle = (name: string): void =>
    setUnticked((current) => {
      const next = new Set(current)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  return (
    <section
      data-testid="agent-plan"
      className="flex flex-col gap-2 rounded-lg border border-border/70 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-ui-sm font-medium">
          <ListTree aria-hidden className="size-3.5 text-muted-foreground" />
          {props.plan.length} {props.plan.length === 1 ? 'task' : 'tasks'} in parallel
        </h3>
        {run === null ? (
          <Button
            type="button"
            size="xs"
            data-testid="agent-plan-run"
            disabled={kept === 0}
            onClick={() => start([...unticked], review)}
          >
            <Play data-icon="inline-start" />
            Run {kept === 1 ? 'task' : `${String(kept)} tasks`}
          </Button>
        ) : running ? (
          <Button type="button" size="xs" variant="outline" onClick={stop}>
            <Square data-icon="inline-start" />
            Stop all
          </Button>
        ) : null}
      </div>
      <ol className="flex flex-col gap-2">
        {props.plan.map((task) => {
          const status = statusOf(task.name)
          const files = status?.patch ? filesIn(status.patch) : 0
          const out = run === null && skipped.has(task.name)
          return (
            <li
              key={task.name}
              className={cn('flex flex-col gap-1', out && 'opacity-50')}
              data-testid="agent-plan-task"
            >
              <div className="flex items-center gap-2 text-ui-sm">
                {run === null ? (
                  <Checkbox
                    checked={!unticked.has(task.name)}
                    onCheckedChange={() => toggle(task.name)}
                    aria-label={`Run ${task.name}`}
                  />
                ) : status === undefined ? (
                  <CircleDashed aria-hidden className="size-3.5 text-muted-foreground" />
                ) : (
                  <StatusIcon status={status.status} />
                )}
                <span className="font-mono text-ui-xs font-medium">{task.name}</span>
                <span className="ml-auto shrink-0 text-ui-xs text-muted-foreground">
                  {run === null
                    ? out
                      ? unticked.has(task.name)
                        ? 'Skipped'
                        : 'Skipped: waits on a skipped task'
                      : 'Not started'
                    : status === undefined
                      ? 'Skipped'
                      : STATUS_LABEL[status.status]}
                </span>
              </div>
              {status?.summary ? (
                <div className="pl-5.5">
                  <MarkdownText source={status.summary} />
                </div>
              ) : status?.error ? (
                <p role="alert" className="pl-5.5 text-ui-xs text-destructive">
                  {status.error}
                </p>
              ) : (
                <p className="pl-5.5 text-ui-xs text-pretty break-words text-muted-foreground">
                  {task.prompt}
                  {task.dependsOn.length > 0 ? ` After: ${task.dependsOn.join(', ')}.` : ''}
                </p>
              )}
              {files > 0 ? (
                <p className="flex w-fit items-center gap-1.5 pl-5.5 text-ui-xs text-muted-foreground">
                  <FileDiff aria-hidden className="size-3.5" />
                  {files} {files === 1 ? 'file' : 'files'} changed in a proposed patch
                </p>
              ) : null}
            </li>
          )
        })}
      </ol>
      {run === null ? (
        <label className="flex w-fit items-center gap-2 text-ui-xs text-muted-foreground">
          <Checkbox checked={review} onCheckedChange={(next) => setReview(next === true)} />
          Review the results when every task is done (one more read-only agent)
        </label>
      ) : reviewTask !== null ? (
        <div
          className="flex flex-col gap-1 border-t border-border/60 pt-2"
          data-testid="agent-plan-review"
        >
          <div className="flex items-center gap-2 text-ui-sm">
            <StatusIcon status={reviewTask.status} />
            <span className="font-medium">Review</span>
            <span className="ml-auto shrink-0 text-ui-xs text-muted-foreground">
              {STATUS_LABEL[reviewTask.status]}
            </span>
          </div>
          {reviewTask.summary ? (
            <div className="pl-5.5">
              <MarkdownText source={reviewTask.summary} />
            </div>
          ) : reviewTask.error ? (
            <p role="alert" className="pl-5.5 text-ui-xs text-destructive">
              {reviewTask.error}
            </p>
          ) : null}
        </div>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
