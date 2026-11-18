import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { AutomaticHealing } from '@/components/home/automatic-healing'
import {
  ComposerAttachButton,
  ComposerAttachmentTray,
} from '@/components/home/composer/composer-attachments'
import { ComposerDictateButton } from '@/components/home/composer/composer-dictate-button'
import { ComposerEditor, queueSteerPlaceholder } from '@/components/home/composer/composer-editor'
import { ComposerFocusContext } from '@/components/home/composer/composer-focus-context'
import { ComposerModeSwitcher } from '@/components/home/composer/composer-mode-switcher'
import { ComposerSendButton } from '@/components/home/composer/composer-send-button'
import { ComposerShell } from '@/components/home/composer/composer-shell'
import { ComposerStrip } from '@/components/home/composer/composer-strip'
import { ComposerWorkspaceRow } from '@/components/home/composer/composer-workspace-row'
import { findAgentModeOption } from '@/components/home/data/composer-options'
import { AgentModePicker } from '@/components/home/pickers/agent-mode-picker'
import { HarnessModelPicker } from '@/components/home/pickers/harness-model-picker'
import { PermissionsPicker } from '@/components/home/pickers/permissions-picker'
import { ComposerToolbar } from '@/components/home/toolbar/composer-toolbar'
import { AgentTranscript } from '@/components/chat/agent-transcript'
import { toast } from 'sonner'
import { useWorktreeCreateMutation } from '@/hooks/api/use-workspaces'
import { useAgentChat } from '@/hooks/use-agent-chat'
import { useComposerAttachments } from '@/hooks/use-composer-attachments'
import { attachingBlock } from '@/lib/composer/attachments'
import { worktreeBranchNameError } from '@/lib/worktree/worktree-branch-name'
import { worktreeBranchFor, worktreeRequest } from '@/lib/worktree/worktree-source'
import { useComposerDraftStore, useComposerStore } from '@/stores/composer/composer-store'
import { HOME_CHAT_KEY } from '@/stores/composer/message-queue-store'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

/** How long the reason stays up after a blocked send was tried. */
const REASON_REVEAL_MS = 2600

/** A layer above Home that owns focus while it is open. */
const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]'

interface HomeComposerProps {
  /** Shown under the card in Agent mode; null for nothing. */
  readonly workspaceSlot: ReactNode
  /** Home is the surface in front: no Settings or history overlay sits over it. */
  readonly active: boolean
}

export function HomeComposer(props: HomeComposerProps): ReactNode {
  const mode = useComposerStore((state) => state.mode)
  const setMode = useComposerStore((state) => state.setMode)
  const access = useComposerStore((state) => state.access)
  const setAccess = useComposerStore((state) => state.setAccess)
  const agentMode = useComposerStore((state) => state.agentMode)
  const setAgentMode = useComposerStore((state) => state.setAgentMode)
  const agentDraft = useComposerDraftStore((state) => state.drafts.agent)
  const setDraft = useComposerDraftStore((state) => state.setDraft)
  const agentFolder = useAgentFolder()
  const chosenFolder = useWorkspaceSelectionStore((state) => state.workspacePath)
  const worktreeOnSend = useWorktreeOnSend()
  const chat = useAgentChat(HOME_CHAT_KEY, agentFolder, {
    folderPending: worktreeOnSend.pending,
  })
  const attached = useComposerAttachments(HOME_CHAT_KEY)

  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const focusEditor = useCallback((): boolean => {
    const editor = editorRef.current
    if (editor === null) return false
    editor.focus({ preventScroll: true })
    return true
  }, [])
  useEditorFocusOnActivation(editorRef, props.active)

  // Pressing Enter on a prompt that cannot send must not be silent: the reason the Send button
  // carries is shown for a moment, as if it had been hovered.
  const [reasonRevealed, setReasonRevealed] = useState(false)
  const revealTimer = useRef<number | null>(null)
  const hideReason = useCallback((): void => {
    if (revealTimer.current !== null) window.clearTimeout(revealTimer.current)
    revealTimer.current = null
    setReasonRevealed(false)
  }, [])
  const revealReason = (): void => {
    if (revealTimer.current !== null) window.clearTimeout(revealTimer.current)
    setReasonRevealed(true)
    revealTimer.current = window.setTimeout(hideReason, REASON_REVEAL_MS)
  }
  useEffect(
    () => () => {
      if (revealTimer.current !== null) window.clearTimeout(revealTimer.current)
    },
    [],
  )
  const blockedReason =
    attachingBlock(attached.adding) ?? worktreeOnSend.reason ?? chat.blockedReason(agentDraft)
  const submit = (): void => {
    if (attachingBlock(attached.adding) !== null || worktreeOnSend.reason !== null) {
      revealReason()
      return
    }
    if (!chat.submit(agentDraft, agentMode, () => setDraft('agent', ''))) {
      revealReason()
      return
    }
    hideReason()
    // The prompt waits in the queue; it runs once the worktree exists and is chosen.
    if (worktreeOnSend.pending) worktreeOnSend.create()
  }
  const steer = (): void => {
    if (attachingBlock(attached.adding) !== null || worktreeOnSend.reason !== null) {
      revealReason()
      return
    }
    if (!chat.steer(agentDraft, agentMode, () => setDraft('agent', ''))) {
      revealReason()
      return
    }
    hideReason()
    if (worktreeOnSend.pending) worktreeOnSend.create()
  }

  return (
    <ComposerFocusContext value={focusEditor}>
      <div
        data-testid="home-composer"
        data-tour="composer"
        data-composer-mode={mode}
        className="flex flex-col gap-3"
      >
        <div data-tour="modes" className="flex justify-start">
          <ComposerModeSwitcher
            mode={mode}
            disabled={false}
            onSwitch={() => {
              hideReason()
              setMode(mode === 'repair' ? 'agent' : 'repair')
            }}
          />
        </div>
        {/* Heals start on their own from failed CI/CD runs, so Healing has no prompt to send:
            it is where each repository's automatic healing is watched and switched. */}
        {mode === 'repair' ? (
          <AutomaticHealing />
        ) : (
          <>
            <AgentTranscript chatKey={HOME_CHAT_KEY} />
            <ComposerShell
              strip={
                <ComposerStrip
                  chatKey={HOME_CHAT_KEY}
                  folderPath={agentFolder}
                  onOpenChange={null}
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
                  value={agentDraft}
                  placeholder={
                    chat.pending
                      ? queueSteerPlaceholder()
                      : findAgentModeOption(agentMode).placeholder
                  }
                  readOnly={false}
                  spellCheck
                  onChange={(text) => {
                    hideReason()
                    setDraft('agent', text)
                  }}
                  onSubmit={submit}
                  onSteer={chat.pending ? steer : null}
                  onPasteFiles={attached.addFiles}
                  // A worktree still to be made has no skills of its own yet: the folder's are listed.
                  slash={{
                    folderPath: agentFolder ?? chosenFolder,
                    onLocalCommand: setAgentMode,
                  }}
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
                        onStop={chat.pending ? chat.stop : null}
                        reasonRevealed={reasonRevealed}
                        onReasonDismiss={hideReason}
                        onSubmit={submit}
                      />
                    </>
                  }
                />
              }
            />
            {chat.sendError !== null ? (
              <p role="alert" className="text-ui-xs text-pretty text-destructive">
                {chat.sendError}
              </p>
            ) : null}
            <div data-tour="workspace">
              <ComposerWorkspaceRow workspaceSlot={props.workspaceSlot} />
            </div>
          </>
        )}
      </div>
    </ComposerFocusContext>
  )
}

/**
 * Puts the caret in the prompt when Home comes to the front: on mount (the route just became
 * `/`) and when an overlay over Home closes.
 */
function useEditorFocusOnActivation(
  editorRef: RefObject<HTMLTextAreaElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    if (!active) return
    const focusUnlessOverlaid = (): void => {
      const editor = editorRef.current
      if (editor === null) return
      const focused = document.activeElement
      // A dialog or menu still on screen holds focus on purpose (and traps it); typing would
      // otherwise land in the page behind it.
      if (focused instanceof HTMLElement && focused.closest(OVERLAY_SELECTOR) !== null) return
      editor.focus({ preventScroll: true })
    }
    const frame = requestAnimationFrame(focusUnlessOverlaid)
    // A closing overlay (the command palette that navigated here, Settings) keeps focus until
    // its exit animation ends, after the frame above. If that leaves focus nowhere, take it.
    const settle = window.setTimeout(() => {
      const focused = document.activeElement
      if (focused === null || focused === document.body) focusUnlessOverlaid()
    }, 250)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(settle)
    }
  }, [active, editorRef])
}

/**
 * A prompt sent with the chip on New worktree makes the worktree first, at send:
 * the prompt is queued, the worktree is created from the draft name and start, and choosing it
 * gives the queue its folder. A failure leaves the prompt queued and says why.
 */
function useWorktreeOnSend(): {
  readonly pending: boolean
  readonly reason: string | null
  readonly create: () => void
} {
  const workspacePath = useWorkspaceSelectionStore((state) => state.workspacePath)
  const mode = useWorkspaceSelectionStore((state) => state.mode)
  const draftBranch = useWorkspaceSelectionStore((state) => state.draftBranch)
  const draftSource = useWorkspaceSelectionStore((state) => state.draftSource)
  const create = useWorktreeCreateMutation()
  const pending = mode === 'new-worktree' && workspacePath !== null
  const name = worktreeBranchFor(draftSource, draftBranch)
  const nameError = pending ? worktreeBranchNameError(name) : null
  return {
    pending,
    reason: create.isPending ? 'Creating the worktree…' : nameError,
    create: () => {
      if (!pending || create.isPending) return
      create.mutateAsync(worktreeRequest(workspacePath, draftBranch, draftSource)).then(
        (worktree) => {
          const selection = useWorkspaceSelectionStore.getState()
          selection.selectWorktree(worktree.path)
          selection.setDraftBranch('')
        },
        (error: unknown) =>
          toast.error(error instanceof Error ? error.message : 'Could not create the worktree.'),
      )
    },
  }
}

/**
 * The checkout the workspace chip points the agent at. A worktree still to be made has no
 * changes of its own yet, so it has no folder to read.
 */
function useAgentFolder(): string | null {
  return useWorkspaceSelectionStore((state) => {
    if (state.mode === 'existing-worktree') return state.worktreePath
    if (state.mode === 'local') return state.workspacePath
    return null
  })
}
