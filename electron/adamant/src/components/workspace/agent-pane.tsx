import { useCallback, useRef, useState, type ReactNode } from 'react'
import { GitBranch, MessageSquareText } from 'lucide-react'
import { type WorkspaceFolder } from '@adamant/shared'
import { ComposerEditor } from '@/components/home/composer/composer-editor'
import { ComposerFocusContext } from '@/components/home/composer/composer-focus-context'
import { ComposerSendButton } from '@/components/home/composer/composer-send-button'
import { ComposerShell } from '@/components/home/composer/composer-shell'
import { HarnessModelPicker } from '@/components/home/pickers/harness-model-picker'
import { PermissionsPicker } from '@/components/home/pickers/permissions-picker'
import { ComposerToolbar } from '@/components/home/toolbar/composer-toolbar'
import { Button } from '@/components/ui/button'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

// The runner that executes an Agent prompt is a later piece of work. Until it lands the prompt
// can be written and its settings chosen, and Send says so instead of pretending to send.
const AGENT_UNAVAILABLE = 'Local agent runs are not available yet.'

/**
 * The start page's Agent prompt, bound to this folder: the same card, the same model and
 * access pickers, and a draft of its own per folder.
 */
export function WorkspaceAgentPane(props: {
  readonly workspaceKey: string
  readonly folder: WorkspaceFolder
}): ReactNode {
  const { workspaceKey, folder } = props
  const draft = useWorkspaceViewStore((state) =>
    Object.hasOwn(state.agentDrafts, workspaceKey) ? (state.agentDrafts[workspaceKey] ?? '') : '',
  )
  const setAgentDraft = useWorkspaceViewStore((state) => state.setAgentDraft)
  const access = useComposerStore((state) => state.access)
  const setAccess = useComposerStore((state) => state.setAccess)
  const [reasonRevealed, setReasonRevealed] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const focusEditor = useCallback((): boolean => {
    const editor = editorRef.current
    if (editor === null) return false
    editor.focus({ preventScroll: true })
    return true
  }, [])

  return (
    <ComposerFocusContext value={focusEditor}>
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
          <ComposerShell
            editor={
              <ComposerEditor
                ref={editorRef}
                value={draft}
                placeholder={`Describe a task for your coding agent in ${folder.name}`}
                readOnly={false}
                spellCheck
                onChange={(text) => {
                  setReasonRevealed(false)
                  setAgentDraft(workspaceKey, text)
                }}
                onSubmit={() => setReasonRevealed(true)}
              />
            }
            toolbar={
              <ComposerToolbar
                chips={
                  <>
                    <HarnessModelPicker disabled={false} />
                    <PermissionsPicker value={access} disabled={false} onChange={setAccess} />
                  </>
                }
                send={
                  <ComposerSendButton
                    blockedReason={AGENT_UNAVAILABLE}
                    pending={false}
                    reasonRevealed={reasonRevealed}
                    onReasonDismiss={() => setReasonRevealed(false)}
                    onSubmit={() => setReasonRevealed(true)}
                  />
                }
              />
            }
          />
          <p className="px-1 text-ui-xs text-pretty text-muted-foreground">
            {AGENT_UNAVAILABLE} The prompt is kept for this folder until they are. To fix a red
            build now, start a heal from Home.
          </p>
        </div>
      </div>
    </ComposerFocusContext>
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
        onClick={props.onOpenPrompt}
      >
        <MessageSquareText data-icon="inline-start" />
        Open the agent prompt
      </Button>
      <p className="text-ui-xs text-pretty text-muted-foreground">{AGENT_UNAVAILABLE}</p>
    </div>
  )
}
