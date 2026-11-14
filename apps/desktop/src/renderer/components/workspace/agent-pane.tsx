import { type ReactNode } from 'react'
import { GitBranch, MessageSquareText } from 'lucide-react'
import { type AgentPromptTurn, type WorkspaceFolder } from '@adamant/desktop-contract'
import { AgentProposal } from '@/components/workspace/agent-proposal'
import { focusWorkspaceAgentComposer } from '@/components/workspace/workspace-agent-composer'
import { Button } from '@/components/ui/button'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { AgentTranscript } from '@/components/chat/agent-transcript'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { sentOf, useAgentRunStore } from '@/stores/composer/agent-run-store'

const ASK_CHORD = formatChordForDisplay('mod+l')

/** The Agent tab. The command itself lives in the box under every pane of this workspace. */
export function WorkspaceAgentPane(props: {
  readonly workspaceKey: string
  readonly folder: WorkspaceFolder
  readonly onOpenFile: (path: string) => void
}): ReactNode {
  const { folder } = props
  const turn = useAgentRunStore((state) => state.turns[props.workspaceKey])
  const sent = useAgentRunStore((state) => sentOf(state.sent, props.workspaceKey))
  return (
    <div
      data-testid="workspace-agent-pane"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 pt-10 pb-6">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-title-sm font-medium">Agent in {folder.name}</h2>
          <p className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
            <GitBranch aria-hidden className="size-3 shrink-0" />
            <span className="shrink-0 font-mono">{folder.branch ?? 'detached HEAD'}</span>
            <span aria-hidden>·</span>
            <StartTruncatedText className="block min-w-0">{folder.path}</StartTruncatedText>
          </p>
        </div>
        <p className="text-ui-sm text-pretty text-muted-foreground">
          Write the command in the box at the bottom of this workspace. It stays there while you
          look at a file, a terminal, or the diff. Sends run on the coding provider you picked, in
          an isolated snapshot of this folder&apos;s HEAD, and come back as proposed changes you
          choose from. Select code in a file and press {ASK_CHORD} to bring it, unsaved edits
          included, into the prompt.
        </p>
        <AgentTranscript chatKey={props.workspaceKey} onOpenFile={props.onOpenFile} />
        {sent.length === 0 ? <TurnStatus turn={turn} /> : null}
        {turn?.state === 'succeeded' && turn.patch !== null ? (
          <AgentProposal
            folderPath={folder.path}
            turnId={turn.messageId ?? turn.runId ?? 'turn'}
            patch={turn.patch}
            onOpenFile={props.onOpenFile}
          />
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={focusWorkspaceAgentComposer}
        >
          <MessageSquareText data-icon="inline-start" />
          Focus the command box
        </Button>
      </div>
    </div>
  )
}

/** The Agent panel in the sidebar: where the prompt runs, and the way to it. */
export function AgentPanel(props: {
  readonly workspaceKey: string
  readonly folder: WorkspaceFolder
  readonly onOpenPrompt: () => void
}): ReactNode {
  const { folder } = props
  const turn = useAgentRunStore((state) => state.turns[props.workspaceKey])
  return (
    <div data-testid="workspace-agent-panel" className="flex flex-col gap-3 px-2 pt-1">
      <dl className="flex flex-col gap-2 text-ui-xs">
        <div className="flex flex-col gap-0.5">
          <dt className="text-muted-foreground">Folder</dt>
          <dd className="font-medium">
            {folder.name}
            {folder.isWorktree ? (
              <span className="ml-1.5 font-normal text-muted-foreground">
                worktree of {folder.workspaceName}
              </span>
            ) : null}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-muted-foreground">Branch</dt>
          <dd className="font-mono">{folder.branch ?? 'detached HEAD'}</dd>
        </div>
        {folder.remote === null ? null : (
          <div className="flex flex-col gap-0.5">
            <dt className="text-muted-foreground">Repository</dt>
            <dd>{folder.remote}</dd>
          </div>
        )}
      </dl>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-start"
        onClick={() => {
          props.onOpenPrompt()
          focusWorkspaceAgentComposer()
        }}
      >
        <MessageSquareText data-icon="inline-start" />
        Open the agent prompt
      </Button>
      <TurnStatus turn={turn} compact />
    </div>
  )
}

function TurnStatus(props: {
  readonly turn: AgentPromptTurn | undefined
  readonly compact?: boolean
}): ReactNode {
  const { turn } = props
  if (turn === undefined || turn.state === 'none') {
    return (
      <p className="text-ui-xs text-pretty text-muted-foreground">
        Send a prompt from the box below to start a turn.
      </p>
    )
  }
  if (turn.state === 'running') {
    return <p className="text-ui-xs text-muted-foreground">The agent is working on this folder.</p>
  }
  if (turn.state === 'failed' || turn.state === 'cancelled') {
    return (
      <p role="alert" className="text-ui-sm text-pretty text-destructive">
        {turn.error ?? (turn.state === 'cancelled' ? 'The turn was stopped.' : 'The turn failed.')}
      </p>
    )
  }
  if (turn.summary === null) {
    return <p className="text-ui-xs text-muted-foreground">The agent finished this turn.</p>
  }
  return (
    <p
      className={
        props.compact === true
          ? 'text-ui-xs text-pretty whitespace-pre-wrap text-muted-foreground'
          : 'text-ui-sm text-pretty whitespace-pre-wrap'
      }
    >
      {turn.summary}
    </p>
  )
}
