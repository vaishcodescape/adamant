import { useEffect, useState, type ReactNode } from 'react'
import {
  FileDiff,
  FilePen,
  FilePlus,
  FileText,
  FileX,
  FolderSearch,
  ListTodo,
  Package,
  Search,
  SquareTerminal,
  X,
  type LucideIcon,
} from 'lucide-react'
import { type AgentPromptTurn, type ProviderId } from '@adamant/shared'
import { AgentPlanCard } from '@/components/chat/agent-plan-card'
import { MarkdownText } from '@/components/chat/markdown-text'
import { ProviderIcon } from '@/components/providers/provider-icon'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import {
  formatElapsed,
  groupSteps,
  STEP_VERB,
  workingVerb,
  type StepFamily,
  type StepGroup,
} from '@/lib/composer/agent-steps'
import { cn } from '@/lib/utils'
import { sentOf, useAgentRunStore, type SentPrompt } from '@/stores/composer/agent-run-store'
import { PromptText } from '@/components/chat/prompt-text'

const FAMILY_ICON: Readonly<Record<StepFamily, LucideIcon>> = {
  read: FileText,
  edit: FilePen,
  write: FilePlus,
  delete: FileX,
  run: SquareTerminal,
  search: Search,
  find: FolderSearch,
  plan: ListTodo,
  other: Package,
}

/** The answer without its machine-readable task list, which the plan card shows instead. */
function withoutPlanBlock(answer: string): string {
  return answer.replace(/```tasks\s*\n[\s\S]*?```\s*$/, '').trimEnd()
}

/** How many files a unified diff touches. */
function filesIn(patch: string): number {
  return patch.split('\n').filter((line) => line.startsWith('diff --git ')).length
}

/**
 * One chat's conversation with the agent: each prompt it took, then its reply as it comes in
 * (working, the answer, the files it changed, or why it stopped). Prompts still waiting their
 * turn are not here; they sit in the queue above the composer until the agent takes them.
 */
export function AgentTranscript(props: { readonly chatKey: string }): ReactNode {
  const sent = useAgentRunStore((state) => sentOf(state.sent, props.chatKey))
  if (sent.length === 0) return null
  return (
    <ol data-testid="agent-transcript" className="flex flex-col gap-4">
      {sent.map((entry: SentPrompt) => (
        <li key={entry.id} className="flex flex-col gap-2">
          <p className="w-fit max-w-[85%] self-end rounded-lg bg-muted px-3 py-2 text-ui-sm break-words whitespace-pre-wrap">
            <PromptText text={entry.text} folderPath={entry.folder} />
          </p>
          <AgentReply turn={entry.turn} provider={entry.provider} startedAt={entry.startedAt} />
          {entry.turn.state === 'succeeded' &&
          entry.turn.plan !== null &&
          entry.turn.messageId !== null ? (
            <AgentPlanCard
              folder={entry.folder}
              messageId={entry.turn.messageId}
              plan={entry.turn.plan}
            />
          ) : null}
        </li>
      ))}
    </ol>
  )
}

/**
 * One run of like steps: a heading such as "Edited 3 files", and under it, when there is more than
 * one, a line per step naming what it touched. A step that failed is marked on its own line.
 */
function StepGroupRow(props: { readonly group: StepGroup }) {
  const { group } = props
  const Icon = FAMILY_ICON[group.family]
  const single = group.steps.length === 1 ? group.steps[0] : undefined
  return (
    <li className="flex flex-col gap-1 text-ui-xs text-muted-foreground">
      <span className="flex min-w-0 items-center gap-2">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">{group.title}</span>
        {single?.detail ? (
          <span className="truncate font-mono text-foreground/70">{single.detail}</span>
        ) : null}
        {group.failed ? (
          <X aria-label="failed" className="size-3 shrink-0 text-destructive" />
        ) : null}
      </span>
      {single === undefined ? (
        <ol className="ml-[7px] flex flex-col gap-1 border-l border-border pl-3.5">
          {group.steps.map((step) => (
            <li key={step.id} className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0">{STEP_VERB[group.family]}</span>
              {step.detail ? (
                <>
                  <span aria-hidden className="shrink-0 text-muted-foreground/50">
                    ·
                  </span>
                  <span className="truncate font-mono text-foreground/70" title={step.detail}>
                    {step.detail}
                  </span>
                </>
              ) : null}
              {step.outcome === 'error' ? (
                <X aria-label="failed" className="size-3 shrink-0 text-destructive" />
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  )
}

/** Seconds since `since`, ticking once a second while shown. */
function Elapsed(props: { readonly since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <span className="tabular-nums">({formatElapsed(now - props.since)})</span>
}

/**
 * The line under the steps while the agent works: the mark of the CLI it runs on, moving, then
 * what it is doing and for how long, e.g. "Editing … (2m 0s)".
 */
function WorkingLine(props: {
  readonly provider: ProviderId
  readonly steps: AgentPromptTurn['steps']
  readonly startedAt: number
}) {
  return (
    <p
      role="status"
      data-testid="agent-working-line"
      className="flex items-center gap-2 text-ui-sm text-muted-foreground"
    >
      <ProviderIcon
        providerId={props.provider}
        className={cn(
          'size-4',
          // Claude's asterisk turns, as it does in its own CLI; the other marks breathe.
          props.provider === 'claude'
            ? 'motion-safe:animate-[spin_3s_linear_infinite]'
            : 'text-foreground motion-safe:animate-pulse',
        )}
      />
      <span>{workingVerb(props.steps)}</span>
      <AgentSpinningDots className={undefined} testId={undefined} variant="typing" tone="muted" />
      <Elapsed since={props.startedAt} />
    </p>
  )
}

/** What the agent did, grouped: the live trail while it works, a fold-out once it is done. */
function Steps(props: { readonly steps: AgentPromptTurn['steps']; readonly live: boolean }) {
  const { steps, live } = props
  if (steps.length === 0) return null
  const list = (
    <ol className="flex flex-col gap-1.5" data-testid="agent-steps">
      {groupSteps(steps).map((group) => (
        <StepGroupRow key={group.id} group={group} />
      ))}
    </ol>
  )
  if (live) return list
  return (
    <details className="group text-ui-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer list-none outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        Worked through {steps.length} {steps.length === 1 ? 'step' : 'steps'}
      </summary>
      <div className="pt-1.5">{list}</div>
    </details>
  )
}

function AgentReply(props: {
  readonly turn: AgentPromptTurn
  readonly provider: ProviderId
  readonly startedAt: number
}): ReactNode {
  const { turn } = props
  if (turn.state === 'running' || turn.state === 'none') {
    return (
      <div className="flex flex-col gap-2" data-testid="agent-reply-working">
        <Steps steps={turn.steps} live />
        <WorkingLine provider={props.provider} steps={turn.steps} startedAt={props.startedAt} />
      </div>
    )
  }
  if (turn.state === 'failed' || turn.state === 'cancelled') {
    return (
      <div className="flex flex-col gap-2">
        <Steps steps={turn.steps} live={false} />
        <p role="alert" className="text-ui-sm text-pretty text-destructive">
          {turn.error ??
            (turn.state === 'cancelled' ? 'The turn was stopped.' : 'The turn failed.')}
        </p>
      </div>
    )
  }
  const files = turn.patch === null ? 0 : filesIn(turn.patch)
  return (
    <div className="flex flex-col gap-2" data-testid="agent-reply">
      <Steps steps={turn.steps} live={false} />
      {turn.summary === null ? (
        <p className="text-ui-sm text-muted-foreground">
          The agent finished this turn without a written answer.
        </p>
      ) : (
        <MarkdownText source={turn.plan === null ? turn.summary : withoutPlanBlock(turn.summary)} />
      )}
      {files > 0 ? (
        <p className="flex w-fit items-center gap-1.5 rounded-md bg-foreground/5 px-2 py-1 text-ui-xs text-muted-foreground">
          <FileDiff aria-hidden className="size-3.5" />
          {files} {files === 1 ? 'file' : 'files'} changed in a proposed patch
        </p>
      ) : null}
    </div>
  )
}
