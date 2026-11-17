import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChevronsUpDown, Dices } from 'lucide-react'
import { type Workspace, type Worktree } from '@adamant/desktop-contract'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { Label } from '@/components/ui/label'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { useWorktreeCreateMutation } from '@/hooks/api/use-workspaces'
import { cn } from '@/lib/utils'
import { managedWorktreeDir } from '@/lib/worktree/managed-worktree-dir'
import { proposeWorktreeBranch, worktreeBranchNameError } from '@/lib/worktree/worktree-branch-name'
import {
  availableSource,
  filterWorktreeSourceOptions,
  worktreeBranchFor,
  worktreeRequest,
  worktreeSourceId,
  worktreeSourceOptions,
  type WorktreeSourceOption,
} from '@/lib/worktree/worktree-source'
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
  /** The folder's local branches, from the same listing, to start from or check out. */
  readonly branches: ReadonlyArray<string>
  /** The folder's remote-tracking branches, from the same listing, to start a new branch from. */
  readonly remoteBranches: ReadonlyArray<string>
  /** What happens once it exists. Absent: the workspace chip chooses it for the next prompt. */
  readonly onCreated?: (worktree: Worktree) => void
}

/**
 * The new-worktree form: where it starts (the current branch, with or without its uncommitted
 * work, another branch, or an existing branch as it is), the new branch's name (prefilled from
 * the branch prefix setting and a friendly slug), the folder it will be made in, and Create. The
 * name and the start live in the selection store, so the chip and the send path read the same.
 */
export function NewWorktreeForm(props: NewWorktreeFormProps): ReactNode {
  const { workspace, root, worktrees } = props
  const draft = useWorkspaceSelectionStore((state) => state.draftBranch)
  const setDraftBranch = useWorkspaceSelectionStore((state) => state.setDraftBranch)
  const selectWorktree = useWorkspaceSelectionStore((state) => state.selectWorktree)
  const savedSource = useWorkspaceSelectionStore((state) => state.draftSource)
  const setDraftSource = useWorkspaceSelectionStore((state) => state.setDraftSource)
  const prefix = useSettingsStore((state) => state.worktreeBranchPrefix)
  const create = useWorktreeCreateMutation()
  const inputId = useId()
  const statusId = useId()

  const options = worktreeSourceOptions({
    currentBranch: workspace.branch,
    dirtyCount: worktrees.find((worktree) => worktree.isMain)?.dirtyCount ?? null,
    branches: props.branches,
    remoteBranches: props.remoteBranches,
    checkedOut: new Set(worktrees.flatMap((worktree) => worktree.branch ?? [])),
  })
  const source = availableSource(savedSource, options)
  const existing = source.kind === 'existing'
  const name = worktreeBranchFor(source, draft)
  const ruleError = worktreeBranchNameError(name)
  const taken = !existing && worktrees.some((worktree) => worktree.branch === name)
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
    create.mutateAsync(worktreeRequest(workspace.path, draft, source)).then(
      (worktree) => {
        if (props.onCreated) props.onCreated(worktree)
        else selectWorktree(worktree.path)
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
      <WorktreeSourceSelect
        options={options}
        value={worktreeSourceId(source)}
        onChange={(option) => {
          setDraftSource(option.source)
          if (create.isError) create.reset()
        }}
      />
      {existing ? (
        <p className="pl-1 text-ui-xs text-muted-foreground" data-testid="new-worktree-existing">
          Checks out <span className="font-mono text-foreground/85">{name}</span> as it is, with no
          new branch.
        </p>
      ) : (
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
            <TooltipWrapper
              label={SUGGEST_LABEL}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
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
        </div>
      )}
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

/**
 * Where the worktree starts, grouped: new branches, then existing ones checked out as they are.
 * The list opens inside the form, under the button, with a search box over it, so there is no
 * second popover on top of the one this form is already in.
 */
function WorktreeSourceSelect(props: {
  readonly options: ReadonlyArray<WorktreeSourceOption>
  readonly value: string
  readonly onChange: (option: WorktreeSourceOption) => void
}): ReactNode {
  const labelId = useId()
  const valueId = useId()
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (open) searchRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    // The popover this form is in listens for Escape on the document, ahead of React, so the
    // list takes it earlier still. It closes only the list and gives focus back to the button.
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      setQuery('')
      triggerRef.current?.focus()
    }
    window.addEventListener('keydown', closeOnEscape, true)
    return () => window.removeEventListener('keydown', closeOnEscape, true)
  }, [open])

  const shown = filterWorktreeSourceOptions(props.options, query)
  const fresh = shown.filter((option) => option.group === 'new')
  const existing = shown.filter((option) => option.group === 'existing')
  const selected = props.options.find((option) => option.id === props.value)

  const close = (): void => {
    setOpen(false)
    setQuery('')
  }
  const choose = (option: WorktreeSourceOption): void => {
    props.onChange(option)
    close()
  }
  const row = (option: WorktreeSourceOption): ReactNode => (
    <CommandItem
      key={option.id}
      value={option.id}
      data-checked={option.id === props.value ? 'true' : 'false'}
      onSelect={() => choose(option)}
    >
      <span className="min-w-0 flex-1 truncate">{option.label}</span>
    </CommandItem>
  )

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span id={labelId} className="pl-1 text-ui-xs font-medium text-muted-foreground">
        Start from
      </span>
      <Button
        type="button"
        ref={triggerRef}
        variant="outline"
        size="sm"
        // The label and the chosen source, so a screen reader names the button and says its value.
        aria-labelledby={`${labelId} ${valueId}`}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className="w-full min-w-0 justify-between"
        data-testid="new-worktree-source"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span id={valueId} className="min-w-0 flex-1 truncate text-left">
          {selected?.label ?? ''}
        </span>
        <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Button>
      {open ? (
        <div
          id={listId}
          className="rounded-md border border-border bg-card"
          data-testid="new-worktree-source-list"
        >
          <Command variant="embedded" selection="flat" shouldFilter={false}>
            <CommandInput
              ref={searchRef}
              aria-label="Search branches"
              value={query}
              onValueChange={setQuery}
              placeholder="Search branches…"
              spellCheck={false}
            />
            <CommandList className="max-h-48 p-1">
              {shown.length === 0 ? <CommandEmpty>No matching branches.</CommandEmpty> : null}
              {fresh.length === 0 ? null : (
                <CommandGroup heading="New branch from">{fresh.map(row)}</CommandGroup>
              )}
              {existing.length === 0 ? null : (
                <CommandGroup heading="Check out an existing branch">
                  {existing.map(row)}
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </div>
      ) : null}
    </div>
  )
}
