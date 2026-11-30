import { useCallback, useRef, useState, type ReactNode } from 'react'
import { type DiffScope } from '@adamant/desktop-contract'
import { ComposerCheckoutSwitcher } from '@/components/home/composer/composer-checkout-switcher'
import {
  ComposerAttachButton,
  ComposerAttachmentTray,
} from '@/components/home/composer/composer-attachments'
import { ComposerDictateButton } from '@/components/home/composer/composer-dictate-button'
import { ComposerEditor, queueSteerPlaceholder } from '@/components/home/composer/composer-editor'
import { ComposerFocusContext } from '@/components/home/composer/composer-focus-context'
import { ComposerSendButton } from '@/components/home/composer/composer-send-button'
import { ComposerShell } from '@/components/home/composer/composer-shell'
import { ComposerStrip } from '@/components/home/composer/composer-strip'
import { findAgentModeOption } from '@/components/home/data/composer-options'
import { AgentModePicker } from '@/components/home/pickers/agent-mode-picker'
import { HarnessModelPicker } from '@/components/home/pickers/harness-model-picker'
import { PermissionsPicker } from '@/components/home/pickers/permissions-picker'
import { ComposerToolbar } from '@/components/home/toolbar/composer-toolbar'
import { useAgentChat } from '@/hooks/use-agent-chat'
import { useComposerAttachments } from '@/hooks/use-composer-attachments'
import { useAgentContextPublisher, type RepositoryFacts } from '@/hooks/use-agent-context-publisher'
import { attachingBlock } from '@/lib/composer/attachments'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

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
  /** Shows the Agent tab, where the reply appears, once a prompt is sent. */
  readonly onSent: () => void
  /** The branch the checkout is on, if the view knows it. */
  readonly branch?: string | null
  /** Red checks and conflicted pull requests, where the view knows them. */
  readonly facts?: RepositoryFacts
}): ReactNode {
  const { workspaceKey } = props
  useAgentContextPublisher(workspaceKey, props.folderPath, props.branch ?? null, props.facts)
  const draft = useWorkspaceViewStore((state) =>
    Object.hasOwn(state.agentDrafts, workspaceKey) ? (state.agentDrafts[workspaceKey] ?? '') : '',
  )
  const setAgentDraft = useWorkspaceViewStore((state) => state.setAgentDraft)
  const access = useComposerStore((state) => state.access)
  const setAccess = useComposerStore((state) => state.setAccess)
  const agentMode = useComposerStore((state) => state.agentMode)
  const setAgentMode = useComposerStore((state) => state.setAgentMode)
  const chat = useAgentChat(workspaceKey, props.folderPath)
  const attached = useComposerAttachments(workspaceKey)
  const [reasonRevealed, setReasonRevealed] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const focusEditor = useCallback((): boolean => {
    const editor = editorRef.current
    if (editor === null) return false
    editor.focus({ preventScroll: true })
    return true
  }, [])

  const blockedReason = attachingBlock(attached.adding) ?? chat.blockedReason(draft)
  const submit = (): void => {
    if (attachingBlock(attached.adding) !== null) {
      setReasonRevealed(true)
      return
    }
    if (!chat.submit(draft, agentMode, () => setAgentDraft(workspaceKey, ''))) {
      setReasonRevealed(true)
      return
    }
    setReasonRevealed(false)
    props.onSent()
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
                runningId={chat.runningId}
                onSendNow={chat.sendNow}
                onStop={chat.stop}
                onResume={chat.resume}
                workingLabel={chat.workingLabel}
              />
            }
            attachments={
              <ComposerAttachmentTray
                attachments={attached.attachments}
                adding={attached.adding}
                onRemove={attached.remove}
              />
            }
            onDropFiles={attached.addFiles}
            editor={
              <ComposerEditor
                ref={editorRef}
                value={draft}
                placeholder={
                  props.folderPath === null
                    ? 'Add a folder before asking the agent'
                    : chat.pending
                      ? queueSteerPlaceholder()
                      : findAgentModeOption(agentMode).placeholder
                }
                readOnly={false}
                spellCheck
                onChange={(text) => {
                  setReasonRevealed(false)
                  setAgentDraft(workspaceKey, text)
                }}
                onSubmit={submit}
                onSteer={
                  chat.pending
                    ? () => {
                        if (attachingBlock(attached.adding) !== null) {
                          setReasonRevealed(true)
                          return
                        }
                        if (!chat.steer(draft, agentMode, () => setAgentDraft(workspaceKey, ''))) {
                          setReasonRevealed(true)
                          return
                        }
                        setReasonRevealed(false)
                        props.onSent()
                      }
                    : null
                }
                slash={{ folderPath: props.folderPath, onLocalCommand: setAgentMode }}
                onPasteFiles={attached.addFiles}
              />
            }
            toolbar={
              <ComposerToolbar
                chips={
                  <>
                    <ComposerAttachButton onPick={attached.pick} />
                    <PermissionsPicker value={access} disabled={false} onChange={setAccess} />
                    <AgentModePicker value={agentMode} disabled={false} onChange={setAgentMode} />
                  </>
                }
                send={
                  <>
                    <HarnessModelPicker disabled={false} />
                    <ComposerDictateButton />
                    <ComposerSendButton
                      blockedReason={blockedReason}
                      pending={chat.pending}
                      draft={draft}
                      onStop={chat.pending ? chat.stop : null}
                      reasonRevealed={reasonRevealed}
                      onReasonDismiss={() => setReasonRevealed(false)}
                      onSubmit={submit}
                    />
                  </>
                }
              />
            }
          />
          {chat.sendError !== null ? (
            <p role="alert" className="mt-2 text-ui-xs text-pretty text-destructive">
              {chat.sendError}
            </p>
          ) : null}
          <ComposerCheckoutSwitcher folderPath={props.folderPath} branch={props.branch ?? null} />
        </div>
      </div>
    </ComposerFocusContext>
  )
}
