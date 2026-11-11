import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { AutomaticHealing } from '@/components/home/automatic-healing'
import { ComposerEditor } from '@/components/home/composer/composer-editor'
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
import { useComposerDraftStore, useComposerStore } from '@/stores/composer/composer-store'
import {
  HOME_CHAT_KEY,
  MAX_QUEUED_MESSAGES,
  useMessageQueueStore,
} from '@/stores/composer/message-queue-store'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

// The runner that executes an Agent prompt is a later ticket. Until it lands a sent prompt waits
// in Home's queue, and anything that needs a turn says so.
const AGENT_UNAVAILABLE = 'Local agent runs are not available yet.'
const EMPTY_PROMPT = 'Write a prompt first.'
const QUEUE_FULL = `The queue holds ${MAX_QUEUED_MESSAGES} messages. Delete one first.`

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
  const queueFull = useMessageQueueStore(
    (state) => (state.queues[HOME_CHAT_KEY]?.length ?? 0) >= MAX_QUEUED_MESSAGES,
  )
  const enqueue = useMessageQueueStore((state) => state.enqueue)
  const agentFolder = useAgentFolder()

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
    agentDraft.trim().length === 0 ? EMPTY_PROMPT : queueFull ? QUEUE_FULL : null
  const submit = (): void => {
    if (blockedReason !== null || !enqueue(HOME_CHAT_KEY, agentDraft, agentMode)) {
      revealReason()
      return
    }
    hideReason()
    setDraft('agent', '')
  }

  return (
    <ComposerFocusContext value={focusEditor}>
      <div data-testid="home-composer" data-composer-mode={mode} className="flex flex-col gap-3">
        <div className="flex justify-start">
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
            <ComposerShell
              strip={
                <ComposerStrip
                  chatKey={HOME_CHAT_KEY}
                  folderPath={agentFolder}
                  onOpenChange={null}
                  unavailableReason={AGENT_UNAVAILABLE}
                />
              }
              editor={
                <ComposerEditor
                  ref={editorRef}
                  value={agentDraft}
                  placeholder={findAgentModeOption(agentMode).placeholder}
                  readOnly={false}
                  spellCheck
                  onChange={(text) => {
                    hideReason()
                    setDraft('agent', text)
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
                      onReasonDismiss={hideReason}
                      onSubmit={submit}
                    />
                  }
                />
              }
            />
            <ComposerWorkspaceRow workspaceSlot={props.workspaceSlot} />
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
