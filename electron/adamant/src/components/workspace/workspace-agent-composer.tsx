import { useCallback, useRef, useState, type ReactNode } from 'react'
import { type DiffScope } from '@adamant/shared'
import { ComposerEditor } from '@/components/home/composer/composer-editor'
import { ComposerFocusContext } from '@/components/home/composer/composer-focus-context'
import { ComposerSendButton } from '@/components/home/composer/composer-send-button'
import { ComposerShell } from '@/components/home/composer/composer-shell'
import { ComposerStrip } from '@/components/home/composer/composer-strip'
import { findAgentModeOption } from '@/components/home/data/composer-options'
import { AgentModePicker } from '@/components/home/pickers/agent-mode-picker'
import { HarnessModelPicker } from '@/components/home/pickers/harness-model-picker'
import { PermissionsPicker } from '@/components/home/pickers/permissions-picker'
import { ComposerToolbar } from '@/components/home/toolbar/composer-toolbar'
import { useComposerStore } from '@/stores/composer/composer-store'
import { MAX_QUEUED_MESSAGES, useMessageQueueStore } from '@/stores/composer/message-queue-store'
import { useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

// The runner that executes an Agent prompt is a later piece of work. Until it lands a sent
// prompt waits in the chat's queue, and anything that needs a turn says so.
const AGENT_UNAVAILABLE = 'Local agent runs are not available yet.'
const EMPTY_PROMPT = 'Write a prompt first.'
const QUEUE_FULL = `The queue holds ${MAX_QUEUED_MESSAGES} messages. Delete one first.`

const COMPOSER_SELECTOR = '[data-workspace-agent-composer] [data-composer-editor]'

/** The prompt stays on the workspace, so a sidebar action can reach it without opening a tab. */
export function focusWorkspaceAgentComposer(): void {
  document.querySelector<HTMLTextAreaElement>(COMPOSER_SELECTOR)?.focus()
}

/**
 * The agent command box for one workspace. It sits under whatever pane is open, and the draft
 * belongs to that workspace, so switching tabs or folders does not mix the text.
 */
export function WorkspaceAgentComposer(props: {
  readonly workspaceKey: string
  /** The workspace's folder, or null before one is added. */
  readonly folderPath: string | null
  readonly onOpenChange: (scope: DiffScope, path: string) => void
}): ReactNode {
  const { workspaceKey } = props
  const draft = useWorkspaceViewStore((state) =>
    Object.hasOwn(state.agentDrafts, workspaceKey) ? (state.agentDrafts[workspaceKey] ?? '') : '',
  )
  const setAgentDraft = useWorkspaceViewStore((state) => state.setAgentDraft)
  const access = useComposerStore((state) => state.access)
  const setAccess = useComposerStore((state) => state.setAccess)
  const agentMode = useComposerStore((state) => state.agentMode)
  const setAgentMode = useComposerStore((state) => state.setAgentMode)
  const queueFull = useMessageQueueStore(
    (state) => (state.queues[workspaceKey]?.length ?? 0) >= MAX_QUEUED_MESSAGES,
  )
  const enqueue = useMessageQueueStore((state) => state.enqueue)
  const [reasonRevealed, setReasonRevealed] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const focusEditor = useCallback((): boolean => {
    const editor = editorRef.current
    if (editor === null) return false
    editor.focus({ preventScroll: true })
    return true
  }, [])

  const blockedReason = draft.trim().length === 0 ? EMPTY_PROMPT : queueFull ? QUEUE_FULL : null
  const submit = (): void => {
    if (blockedReason !== null || !enqueue(workspaceKey, draft, agentMode)) {
      setReasonRevealed(true)
      return
    }
    setAgentDraft(workspaceKey, '')
  }

  return (
    <ComposerFocusContext value={focusEditor}>
      <div
        data-workspace-agent-composer=""
        data-testid="workspace-agent-composer"
        className="shrink-0 px-3 pt-2 pb-3"
      >
        <div className="mx-auto w-full max-w-3xl">
          <ComposerShell
            strip={
              <ComposerStrip
                chatKey={workspaceKey}
                folderPath={props.folderPath}
                onOpenChange={props.onOpenChange}
                unavailableReason={AGENT_UNAVAILABLE}
              />
            }
            editor={
              <ComposerEditor
                ref={editorRef}
                value={draft}
                placeholder={
                  props.folderPath === null
                    ? 'Add a folder before asking the agent'
                    : findAgentModeOption(agentMode).placeholder
                }
                readOnly={false}
                spellCheck
                onChange={(text) => {
                  setReasonRevealed(false)
                  setAgentDraft(workspaceKey, text)
                }}
                onSubmit={submit}
              />
            }
            toolbar={
              <ComposerToolbar
                chips={
                  <>
                    <AgentModePicker value={agentMode} disabled={false} onChange={setAgentMode} />
                    <HarnessModelPicker disabled={false} />
                    <PermissionsPicker value={access} disabled={false} onChange={setAccess} />
                  </>
                }
                send={
                  <ComposerSendButton
                    blockedReason={blockedReason}
                    pending={false}
                    reasonRevealed={reasonRevealed}
                    onReasonDismiss={() => setReasonRevealed(false)}
                    onSubmit={submit}
                  />
                }
              />
            }
          />
        </div>
      </div>
    </ComposerFocusContext>
  )
}
