import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Box,
  ChevronDown,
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
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react'
import { type AgentPromptTurn, type ProviderId } from '@adamant/desktop-contract'
import { AgentPlanCard } from '@/components/chat/agent-plan-card'
import { MarkdownText } from '@/components/chat/markdown-text'
import { PlanDocumentRow } from '@/components/chat/plan-document-row'
import { ProviderIcon } from '@/components/providers/provider-icon'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { WorkingShimmerText } from '@/components/ui/working-shimmer-text'
import {
  formatElapsed,
  groupSteps,
  STEP_VERB,
  thoughtSummary,
  type StepFamily,
  type StepGroup,
} from '@/lib/composer/agent-steps'
import {
  STATUS_ANIMATION_SMOOTH_CADENCE_MS,
  useStatusAnimation,
} from '@/lib/animation/status-animation-clock'
import { cn } from '@/lib/utils'
import { sentOf, useAgentRunStore, type SentPrompt } from '@/stores/composer/agent-run-store'
import { PromptText } from '@/components/chat/prompt-text'
import { AttachmentList } from '@/components/home/composer/composer-attachments'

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
export function AgentTranscript(props: {
  readonly chatKey: string
  /** Opens a file of the chat's folder, where the chat has somewhere to show one. */
  readonly onOpenFile?: ((path: string) => void) | undefined
}): ReactNode {
  const sent = useAgentRunStore((state) => sentOf(state.sent, props.chatKey))
  if (sent.length === 0) return null
  return (
    <ol data-testid="agent-transcript" className="flex flex-col gap-6">
      {sent.map((entry: SentPrompt) => (
        <li key={entry.id} className="flex flex-col gap-3">
          <div className="flex flex-col items-end gap-1">
            <p className="text-[0.65rem] tracking-wide text-muted-foreground uppercase">
              You · {formatSentAt(entry.startedAt)}
            </p>
            <p className="max-w-[85%] text-right text-ui-sm break-words whitespace-pre-wrap">
              <PromptText text={entry.text} folderPath={entry.folder} />
            </p>
            <AttachmentList attachments={entry.attachments} className="max-w-[85%] justify-end" />
          </div>
          <AgentReply turn={entry.turn} provider={entry.provider} startedAt={entry.startedAt} />
          {entry.mode === 'plan' && entry.turn.state === 'succeeded' && entry.turn.summary ? (
            <PlanDocumentRow
              chatKey={props.chatKey}
              sentId={entry.id}
              folder={entry.folder}
              request={entry.text}
              plan={entry.turn.summary}
              onOpenFile={props.onOpenFile}
            />
          ) : null}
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
 * One run of like steps: a heading such as "Ran a command", and under it a line for what it
 * touched. A step that failed is marked on its own line.
 */
const LINE_VERB: Readonly<Record<StepFamily, string>> = {
  ...STEP_VERB,
  run: 'Bash',
}

function StepGroupRow(props: { readonly group: StepGroup }) {
  const { group } = props
  const LineIcon = group.family === 'run' ? Wrench : FAMILY_ICON[group.family]
  const lines = group.steps.filter((step) => step.detail !== null || step.outcome === 'error')
  return (
    <li className="agent-arrive flex flex-col gap-1 text-ui-sm text-muted-foreground">
      <span className="flex min-w-0 items-center gap-2">
        <Box aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">{group.title}</span>
        {group.failed ? (
          <X aria-label="failed" className="size-3 shrink-0 text-destructive" />
        ) : null}
      </span>
      {lines.length > 0 ? (
        <ol className="ml-[7px] flex flex-col gap-1 border-l border-border py-0.5 pl-3">
          {lines.map((step) => (
            <li key={step.id} className="flex min-w-0 items-center gap-1.5">
              <LineIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="shrink-0 font-medium text-foreground">
                {LINE_VERB[group.family]}
              </span>
              {step.detail ? (
                <>
                  <span aria-hidden className="shrink-0 text-muted-foreground/50">
                    ·
                  </span>
                  <span className="truncate font-mono text-foreground/80" title={step.detail}>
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

function formatSentAt(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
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
 * The line under the steps while the agent works: the mark of the CLI it runs on, turning,
 * then "Channeling" and how long the turn has been going.
 */
function WorkingLine(props: { readonly provider: ProviderId; readonly startedAt: number }) {
  return (
    <p
      role="status"
      data-testid="agent-working-line"
      className="agent-arrive flex items-center gap-2 text-ui-sm text-muted-foreground"
    >
      <SpinningMark providerId={props.provider} />
      <WorkingShimmerText className={undefined}>Channeling</WorkingShimmerText>
      <AgentSpinningDots className={undefined} testId={undefined} variant="typing" tone="muted" />
      <Elapsed since={props.startedAt} />
    </p>
  )
}

const SPIN_MS = 2400

/** The provider's mark, turned by the status clock rather than a CSS animation. */
function SpinningMark(props: { readonly providerId: ProviderId }) {
  const write = useCallback((element: HTMLSpanElement, elapsedMs: number) => {
    element.style.transform = `rotate(${((elapsedMs / SPIN_MS) % 1) * 360}deg)`
  }, [])
  const clear = useCallback((element: HTMLSpanElement) => {
    element.style.transform = ''
  }, [])
  const ref = useStatusAnimation(write, clear, STATUS_ANIMATION_SMOOTH_CADENCE_MS)
  return (
    <span ref={ref} className="inline-flex">
      <ProviderIcon providerId={props.providerId} className="size-4 text-foreground" />
    </span>
  )
}

/** A finished turn's steps, folded into one line that opens onto the same rows. */
function ThoughtFold(props: {
  readonly steps: AgentPromptTurn['steps']
  readonly startedAt: number
}) {
  const [open, setOpen] = useState(false)
  const [elapsed] = useState(() => Date.now() - props.startedAt)
  if (props.steps.length === 0) return null
  return (
    <div className="text-ui-sm text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-fit items-center gap-2 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Box aria-hidden className="size-3.5 shrink-0" />
        <span>{thoughtSummary(props.steps, elapsed)}</span>
        <ChevronDown
          aria-hidden
          className={cn('size-3.5 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open ? <div className="pt-2">{stepList(props.steps)}</div> : null}
    </div>
  )
}

/** What the agent did, grouped: the live trail while it works, a fold-out once it is done. */
function stepList(steps: AgentPromptTurn['steps']): ReactNode {
  return (
    <ol className="flex flex-col gap-2" data-testid="agent-steps">
      {groupSteps(steps).map((group) => (
        <StepGroupRow key={group.id} group={group} />
      ))}
    </ol>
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
        {turn.steps.length > 0 ? stepList(turn.steps) : null}
        <WorkingLine provider={props.provider} startedAt={props.startedAt} />
      </div>
    )
  }
  if (turn.state === 'failed' || turn.state === 'cancelled') {
    return (
      <div className="flex flex-col gap-2">
        <ThoughtFold steps={turn.steps} startedAt={props.startedAt} />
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
      <ThoughtFold steps={turn.steps} startedAt={props.startedAt} />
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
