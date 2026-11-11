import { type ReactNode } from 'react'
import { GitBranch, MessageSquareText } from 'lucide-react'
import { type WorkspaceFolder } from '@adamant/shared'
import { focusWorkspaceAgentComposer } from '@/components/workspace/workspace-agent-composer'
import { Button } from '@/components/ui/button'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'

const AGENT_UNAVAILABLE = 'Local agent runs are not available yet.'

/** The Agent tab. The command itself lives in the box under every pane of this workspace. */
export function WorkspaceAgentPane(props: { readonly folder: WorkspaceFolder }): ReactNode {
  const { folder } = props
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
          look at a file, a terminal, or the diff. {AGENT_UNAVAILABLE} The text is kept for this
          folder until a run can start. To fix a red build now, start a heal from Home.
        </p>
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
  readonly folder: WorkspaceFolder
  readonly onOpenPrompt: () => void
}): ReactNode {
  const { folder } = props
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
      <p className="text-ui-xs text-pretty text-muted-foreground">{AGENT_UNAVAILABLE}</p>
    </div>
  )
}
