import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Dices } from 'lucide-react'
import { type Workspace, type Worktree } from '@adamant/shared'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { Label } from '@/components/ui/label'
import { useWorktreeCreateMutation } from '@/hooks/api/use-workspaces'
import { cn } from '@/lib/utils'
import { managedWorktreeDir } from '@/lib/worktree/managed-worktree-dir'
import { proposeWorktreeBranch, worktreeBranchNameError } from '@/lib/worktree/worktree-branch-name'
import { useSettingsStore } from '@/stores/settings/settings-store'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

const SUGGEST_LABEL = 'Suggest another name'

export interface NewWorktreeFormProps {
  /** The folder the worktree is made from. */
  readonly workspace: Workspace
  /** Adamant's worktrees root, or an empty string while it is not known yet. */
  readonly root: string
  /** This folder's worktrees, to catch a branch that is already checked out before asking git. */
  readonly worktrees: ReadonlyArray<Worktree>
}

/**
 * The new-branch form: a name (prefilled from the branch prefix setting and a friendly slug),
 * the branch it starts from, the folder it will be made in, and Create. The name lives in the
 * selection store, so the chip outside the popover reads the same draft.
 */
export function NewWorktreeForm(props: NewWorktreeFormProps): ReactNode {
  const { workspace, root, worktrees } = props
  const draft = useWorkspaceSelectionStore((state) => state.draftBranch)
  const setDraftBranch = useWorkspaceSelectionStore((state) => state.setDraftBranch)
  const selectWorktree = useWorkspaceSelectionStore((state) => state.selectWorktree)
  const prefix = useSettingsStore((state) => state.worktreeBranchPrefix)
  const create = useWorktreeCreateMutation()
  const inputId = useId()
  const statusId = useId()

  const name = draft.trim()
  const ruleError = worktreeBranchNameError(name)
  const taken = worktrees.some((worktree) => worktree.branch === name)
  const invalid = ruleError ?? (taken ? `${name} is already checked out in a worktree.` : null)
  // What main said about the last attempt, until the name changes.
  const failure = invalid === null && create.isError ? create.error.message : null
  const problem = invalid ?? failure
  const target =
    root.length > 0 && ruleError === null ? managedWorktreeDir(root, workspace, name) : null

  // The chip proposes a name as it switches to this form. This covers the form opening with no
  // draft any other way (a restart, or straight after a worktree was made), and leaves an input
  // the user emptied on purpose alone.
  const emptiedByUser = useRef(false)
  useEffect(() => {
    if (draft === '' && !emptiedByUser.current) setDraftBranch(proposeWorktreeBranch(prefix))
  }, [draft, prefix, setDraftBranch])

  const changeName = (next: string): void => {
    emptiedByUser.current = next === ''
    setDraftBranch(next)
    if (create.isError) create.reset()
  }

  const submit = (): void => {
    if (invalid !== null || create.isPending) return
    // The promise rather than `mutate`'s callbacks: those are dropped if the popover closes while
    // git is still checking out, and the new worktree should be chosen either way.
    create
      // `baseRef: null` is the folder's current HEAD, whatever its branch is called.
      .mutateAsync({ workspacePath: workspace.path, branch: name, baseRef: null })
      .then(
        (worktree) => {
          selectWorktree(worktree.path)
          // The next worktree gets a fresh name rather than this one again.
          setDraftBranch('')
        },
        // The failure is shown from the mutation's own state, under the input.
        () => undefined,
      )
  }

  return (
    <form
      className="flex flex-col gap-2.5"
      data-testid="new-worktree-form"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor={inputId} variant="muted" size="xs" className="pl-1">
          New branch name
        </Label>
        <div className="flex min-w-0 items-center gap-1.5">
          <Input
            id={inputId}
            value={draft}
            spellCheck={false}
            autoComplete="off"
            placeholder="New branch name (required)"
            aria-invalid={invalid !== null}
            aria-describedby={statusId}
            className="h-8"
            data-testid="new-worktree-branch-name"
            onChange={(event) => changeName(event.target.value)}
            font="mono"
            size="sm"
          />
          <TooltipWrapper label={SUGGEST_LABEL} side="top" sideOffset={undefined} align={undefined}>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label={SUGGEST_LABEL}
              data-testid="new-worktree-suggest-name"
              onClick={() => changeName(proposeWorktreeBranch(prefix))}
            >
              <Dices className="size-4" aria-hidden />
            </Button>
          </TooltipWrapper>
        </div>
        <span className="pl-1 text-ui-xs text-muted-foreground" data-testid="new-worktree-base">
          {workspace.branch === null ? 'from the current commit' : `from ${workspace.branch}`}
        </span>
      </div>
      {target === null ? null : (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="pl-1 text-ui-xs font-medium text-muted-foreground">Folder</span>
          <TooltipWrapper label={target} side="top" sideOffset={undefined} align="start">
            <StartTruncatedText
              className="block min-w-0 pl-1 font-mono text-ui-xs text-foreground/85"
              data-testid="new-worktree-target"
            >
              {target}
            </StartTruncatedText>
          </TooltipWrapper>
        </div>
      )}
      <div className="flex min-h-7 items-center justify-between gap-3 px-1">
        <span
          id={statusId}
          role="status"
          aria-live="polite"
          className={cn(
            'min-w-0 text-ui-xs text-pretty',
            problem === null ? 'text-muted-foreground' : 'text-destructive',
          )}
          data-testid="new-worktree-status"
        >
          {problem ?? (create.isPending ? 'Creating the worktree…' : null)}
        </span>
        <Button
          type="submit"
          size="sm"
          className="shrink-0"
          disabled={invalid !== null || create.isPending}
          data-testid="new-worktree-create"
        >
          {create.isPending ? (
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          ) : null}
          Create worktree
        </Button>
      </div>
    </form>
  )
}
