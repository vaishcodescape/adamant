import { type ReactNode } from 'react'
import { Check, FileDiff, X } from 'lucide-react'
import { type AgentPromptTurn } from '@adamant/shared'
import { AgentPlanCard } from '@/components/chat/agent-plan-card'
import { MarkdownText } from '@/components/chat/markdown-text'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { sentOf, useAgentRunStore, type SentPrompt } from '@/stores/composer/agent-run-store'
import { PromptText } from '@/components/chat/prompt-text'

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
          <AgentReply turn={entry.turn} />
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

/** What the agent did, one line each: the live trail while it works, a fold-out once it is done. */
function Steps(props: { readonly steps: AgentPromptTurn['steps']; readonly live: boolean }) {
  const { steps, live } = props
  if (steps.length === 0) return null
  const list = (
    <ol className="flex flex-col gap-1" data-testid="agent-steps">
      {steps.map((step) => (
        <li key={step.id} className="flex items-center gap-2 text-ui-xs text-muted-foreground">
          {step.outcome === 'ok' ? (
            <Check aria-hidden className="size-3 shrink-0 text-success" />
          ) : (
            <X aria-hidden className="size-3 shrink-0 text-destructive" />
          )}
          <span className="truncate">{step.label}</span>
        </li>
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

function AgentReply(props: { readonly turn: AgentPromptTurn }): ReactNode {
  const { turn } = props
  if (turn.state === 'running' || turn.state === 'none') {
    return (
      <div className="flex flex-col gap-2" data-testid="agent-reply-working">
        <p role="status" className="flex items-center gap-2 text-ui-sm text-muted-foreground">
          <MutedAgentSpinner />
          {turn.steps.length === 0 ? 'Thinking…' : 'Working on it…'}
        </p>
        <Steps steps={turn.steps} live />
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
