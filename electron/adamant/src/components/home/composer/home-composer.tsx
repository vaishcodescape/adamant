import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ComposerEditor } from '@/components/home/composer/composer-editor'
import { ComposerFocusContext } from '@/components/home/composer/composer-focus-context'
import { ComposerModeSwitcher } from '@/components/home/composer/composer-mode-switcher'
import { ComposerSendButton } from '@/components/home/composer/composer-send-button'
import { ComposerShell } from '@/components/home/composer/composer-shell'
import { ComposerWorkspaceRow } from '@/components/home/composer/composer-workspace-row'
import {
  useRepairComposer,
  type RepairComposer,
} from '@/components/home/composer/use-repair-composer'
import { openSettingsSection } from '@/components/home/data/composer-options'
import { HarnessModelPicker } from '@/components/home/pickers/harness-model-picker'
import { MergeModePicker } from '@/components/home/pickers/merge-mode-picker'
import { PermissionsPicker } from '@/components/home/pickers/permissions-picker'
import { RepositoryPicker } from '@/components/home/pickers/repository-picker'
import { ComposerToolbar } from '@/components/home/toolbar/composer-toolbar'
import { Button } from '@/components/ui/button'
import {
  useComposerDraftStore,
  useComposerStore,
  type ComposerMode,
} from '@/stores/composer/composer-store'

const PLACEHOLDER: Readonly<Record<ComposerMode, string>> = {
  repair: 'Paste the commit SHA of the red build, or a GitHub commit link',
  agent: 'Describe a task for your coding agent',
}

// The runner that executes an Agent prompt is a later ticket. Until it lands the prompt can be
// written and its settings chosen, and Send says so instead of pretending to send.
const AGENT_UNAVAILABLE = 'Local agent runs are not available yet. Use Repair to start a heal.'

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
  const agentDraft = useComposerDraftStore((state) => state.drafts.agent)
  const setDraft = useComposerDraftStore((state) => state.setDraft)
  const repair = useRepairComposer()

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

  const blockedReason = mode === 'agent' ? AGENT_UNAVAILABLE : repair.blockedReason
  const submit = (): void => {
    if (blockedReason !== null) {
      revealReason()
      return
    }
    // Only Repair gets here: Agent always carries a reason.
    repair.start()
  }
  const onTextChange = (text: string): void => {
    hideReason()
    if (mode === 'repair') repair.setDraft(text)
    else setDraft('agent', text)
  }

  return (
    <ComposerFocusContext value={focusEditor}>
      <div data-testid="home-composer" data-composer-mode={mode} className="flex flex-col gap-3">
        <div className="flex justify-start">
          <ComposerModeSwitcher
            mode={mode}
            disabled={repair.starting}
            onSwitch={() => {
              hideReason()
              setMode(mode === 'repair' ? 'agent' : 'repair')
              // The placeholder under the caret has just changed; keep the caret there.
              focusEditor()
            }}
          />
        </div>
        <ComposerShell
          editor={
            <ComposerEditor
              ref={editorRef}
              value={mode === 'repair' ? repair.draft : agentDraft}
              placeholder={PLACEHOLDER[mode]}
              readOnly={mode === 'repair' && repair.starting}
              spellCheck={mode === 'agent'}
              onChange={onTextChange}
              onSubmit={submit}
            />
          }
          toolbar={
            <ComposerToolbar
              chips={
                mode === 'repair' ? (
                  <>
                    <RepositoryPicker
                      repositories={repair.repositories}
                      status={repair.repositoriesStatus}
                      errorMessage={repair.repositoriesError}
                      selected={repair.selected}
                      disabled={repair.starting}
                      onSelect={repair.selectRepository}
                      onRetry={repair.retryRepositories}
                      onOpenRepositorySettings={() => openSettingsSection('repositories')}
                    />
                    <MergeModePicker disabled={repair.starting} />
                  </>
                ) : (
                  <>
                    <HarnessModelPicker disabled={false} />
                    <PermissionsPicker value={access} disabled={false} onChange={setAccess} />
                  </>
                )
              }
              send={
                <ComposerSendButton
                  blockedReason={blockedReason}
                  pending={mode === 'repair' && repair.starting}
                  reasonRevealed={reasonRevealed}
                  onReasonDismiss={hideReason}
                  onSubmit={submit}
                />
              }
            />
          }
        />
        {mode === 'repair' ? (
          <RepairNotices repair={repair} />
        ) : (
          <ComposerWorkspaceRow workspaceSlot={props.workspaceSlot} />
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

/** What Repair says under the card: a failed start, and why a start may not be what was meant. */
function RepairNotices(props: { readonly repair: RepairComposer }): ReactNode {
  const { repair } = props
  const noRepositories = repair.repositoriesStatus === 'ready' && repair.repositories.length === 0
  const loadFailed = repair.repositoriesStatus === 'error'
  if (
    repair.startError === null &&
    !noRepositories &&
    !loadFailed &&
    repair.unconnectedLink === null
  ) {
    return null
  }
  return (
    <div className="flex flex-col gap-1.5 px-1 text-ui-xs">
      {repair.startError === null ? null : (
        <p role="alert" data-testid="composer-error" className="text-pretty text-destructive">
          {repair.startError}
        </p>
      )}
      {loadFailed ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p role="alert" className="text-pretty text-destructive">
            {repair.repositoriesError ?? 'Could not load your repositories.'}
          </p>
          <Button variant="outline" size="xs" onClick={repair.retryRepositories}>
            Try again
          </Button>
        </div>
      ) : null}
      {noRepositories ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
          <span>No repositories are connected yet</span>
          <Button variant="outline" size="xs" onClick={() => openSettingsSection('repositories')}>
            Open repository settings
          </Button>
        </div>
      ) : null}
      {repair.unconnectedLink === null ? null : (
        <p className="text-pretty text-muted-foreground">
          {repair.unconnectedLink.owner}/{repair.unconnectedLink.name} is not connected.
          {repair.selected === null
            ? null
            : ` This heal would start on ${repair.selected.owner}/${repair.selected.name}.`}
        </p>
      )}
    </div>
  )
}
