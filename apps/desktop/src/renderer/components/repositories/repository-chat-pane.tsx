import { useEffect, useRef, type ReactNode } from 'react'
import { GitBranch, Sparkles } from 'lucide-react'
import { AgentTranscript } from '@/components/chat/agent-transcript'
import { focusWorkspaceAgentComposer } from '@/components/workspace/workspace-agent-composer'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { sentOf, useAgentRunStore } from '@/stores/composer/agent-run-store'
import { useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

/**
 * The repository's first tab: a conversation with the agent about this repository. The command
 * box is under every pane; this is where the conversation reads, starting from what the
 * repository needs right now. Activity (commits, checks, pull requests) sits in the left panel.
 */
export function RepositoryChatPane(props: {
  readonly fullName: string
  readonly branch: string | null
  readonly clonePath: string | null
  /** The composer's draft key, so a suggestion lands in the box under the pane. */
  readonly chatKey: string
  /** Prompts drawn from the repository's state, most pressing first. */
  readonly suggestions: ReadonlyArray<string>
  /** Shown instead of the folder line while there is no clone on this computer. */
  readonly noClone: ReactNode
  /** Opens a file of the clone, such as a plan saved from an answer. */
  readonly onOpenFile?: ((path: string) => void) | undefined
}): ReactNode {
  const setAgentDraft = useWorkspaceViewStore((state) => state.setAgentDraft)
  const sent = useAgentRunStore((state) => sentOf(state.sent, props.chatKey))
  const end = useRef<HTMLDivElement | null>(null)
  // The newest message and its reply stay in view as they arrive.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [sent])
  const started = sent.length > 0
  return (
    <div data-testid="repository-chat" className="flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-end gap-5 px-6 pt-10 pb-6">
        {started ? <AgentTranscript chatKey={props.chatKey} onOpenFile={props.onOpenFile} /> : null}
        <div className={started ? 'hidden' : 'flex flex-col gap-1.5'}>
          <h1 className="text-title-sm font-medium">
            What would you like to work on in {props.fullName}?
          </h1>
          {props.clonePath === null ? null : (
            <p className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
              <GitBranch aria-hidden className="size-3 shrink-0" />
              <span className="shrink-0 font-mono">{props.branch ?? 'detached HEAD'}</span>
              <span aria-hidden>·</span>
              <StartTruncatedText className="block min-w-0">{props.clonePath}</StartTruncatedText>
            </p>
          )}
        </div>
        {props.clonePath === null ? (
          <div className="rounded-xl border border-border/70">{props.noClone}</div>
        ) : null}
        {!started && props.suggestions.length > 0 ? (
          <ul aria-label="Suggestions" className="flex flex-col gap-1.5">
            {props.suggestions.map((suggestion) => (
              <li key={suggestion}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-left text-ui-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    setAgentDraft(props.chatKey, suggestion)
                    focusWorkspaceAgentComposer()
                  }}
                >
                  <Sparkles aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">{suggestion}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div ref={end} />
      </div>
    </div>
  )
}
