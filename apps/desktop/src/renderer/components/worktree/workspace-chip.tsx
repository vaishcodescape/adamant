import { useState, type ReactNode } from 'react'
import {
  Check,
  ChevronDown,
  CircleMinus,
  Folder,
  FolderPlus,
  GitBranch,
  Lock,
  RefreshCw,
  Search,
  Split,
  SquareArrowOutUpRight,
  TriangleAlert,
} from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { type Workspace, type WorkspaceWorktrees, type Worktree } from '@adamant/desktop-contract'
import {
  SettingsSegmentedControl,
  type SettingsSegmentedOption,
} from '@/components/settings/controls/settings-segmented-control'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupRow } from '@/components/ui/radio-group'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { NewWorktreeForm } from '@/components/worktree/new-worktree-form'
import { WorkspaceBranchLabel } from '@/components/worktree/workspace-branch-label'
import { WorkspaceModeIcon } from '@/components/worktree/workspace-mode-icon'
import {
  useWorkspaceAddMutation,
  useWorkspaceRemoveMutation,
  useWorkspacesQuery,
  useWorkspacesRefresh,
  useWorktreesQuery,
  workspacesAvailable,
} from '@/hooks/api/use-workspaces'
import { navigateToTabIntent, workspaceTabIntent } from '@/lib/tab-navigation'
import { cn } from '@/lib/utils'
import { deriveWorkspaceChipLabel } from '@/lib/worktree/workspace-chip-label'
import { proposeWorktreeBranch } from '@/lib/worktree/worktree-branch-name'
import { worktreeBranchFor } from '@/lib/worktree/worktree-source'
import {
  changeCountLabel,
  filterWorktrees,
  worktreeBranchLabel,
} from '@/lib/worktree/worktree-tier'
import { useSettingsStore } from '@/stores/settings/settings-store'
import { workspaceKeyOf } from '@/stores/workspace-view/workspace-panes'
import {
  useWorkspaceSelectionStore,
  type WorkspaceMode,
} from '@/stores/workspaces/workspace-selection-store'

const ADD_FOLDER_LABEL = 'Add a folder'
const DESKTOP_ONLY_REASON = 'Folders are available in the desktop app.'
// Above this many worktrees the list gets a search box; it always scrolls past about five rows.
const EXISTING_WORKTREE_SEARCH_THRESHOLD = 5

const TRIGGER_CLASS =
  'inline-flex min-w-0 max-w-full items-center gap-2 rounded-md px-1.5 py-1 text-ui-sm text-muted-foreground opacity-70 transition-[background-color,opacity] hover:bg-accent/50 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 data-[state=open]:bg-accent/50 data-[state=open]:opacity-100 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:opacity-70'

const MODE_OPTIONS: ReadonlyArray<SettingsSegmentedOption<WorkspaceMode>> = [
  { value: 'local', label: 'Local' },
  { value: 'new-worktree', label: 'New worktree' },
  { value: 'existing-worktree', label: 'Existing worktree' },
]

const NO_WORKSPACES: ReadonlyArray<Workspace> = []
const NO_WORKTREES: ReadonlyArray<Worktree> = []
const NO_BRANCHES: ReadonlyArray<string> = []

/**
 * The chip under the prompt that says where local agent work runs: a folder, and either its own
 * checkout, a worktree to be made, or one that already exists. Self-contained: it reads the
 * folders and worktrees through main and keeps the choice in the workspace selection store.
 */
export function WorkspaceChip(): ReactNode {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const workspacesQuery = useWorkspacesQuery()
  const workspaces = workspacesQuery.data ?? NO_WORKSPACES
  const workspacePath = useWorkspaceSelectionStore((state) => state.workspacePath)
  const mode = useWorkspaceSelectionStore((state) => state.mode)
  const worktreePath = useWorkspaceSelectionStore((state) => state.worktreePath)
  const draftBranch = useWorkspaceSelectionStore((state) => state.draftBranch)
  const draftSource = useWorkspaceSelectionStore((state) => state.draftSource)
  const selectWorkspace = useWorkspaceSelectionStore((state) => state.selectWorkspace)
  const selected = workspaces.find((workspace) => workspace.path === workspacePath) ?? null
  // Change counts cost a `git status` per worktree, so they are read only once they can be seen.
  const worktreesQuery = useWorktreesQuery({
    enabled: open || (selected !== null && mode === 'existing-worktree'),
  })
  const refresh = useWorkspacesRefresh()
  const addWorkspace = useWorkspaceAddMutation()

  const addFolder = (): void => {
    addWorkspace.mutate(undefined, {
      onSuccess: (added) => {
        if (added !== null) selectWorkspace(added.path)
      },
      onError: (error) => toast.error(error.message),
    })
  }

  if (workspacesQuery.isPending) {
    return (
      <span
        className="inline-flex items-center gap-2 px-1.5 py-1 text-ui-sm text-muted-foreground opacity-70"
        data-testid="workspace-chip-loading"
      >
        <AgentSpinningDots className="size-4 shrink-0" testId={undefined} variant="dots" />
        Loading folders…
      </span>
    )
  }

  // No folder at all: the chip is the add action itself rather than a popover with nothing in it.
  if (workspaces.length === 0) {
    const available = workspacesAvailable()
    const button = (
      <button
        type="button"
        className={TRIGGER_CLASS}
        disabled={!available || addWorkspace.isPending}
        data-testid="workspace-chip-add"
        onClick={addFolder}
      >
        {addWorkspace.isPending ? (
          <AgentSpinningDots className="size-4 shrink-0" testId={undefined} variant="dots" />
        ) : (
          <FolderPlus className="size-3.5 shrink-0" aria-hidden />
        )}
        <span className="truncate">{ADD_FOLDER_LABEL}</span>
      </button>
    )
    if (available) return button
    return (
      <TooltipWrapper label={DESKTOP_ONLY_REASON} side="top" sideOffset={undefined} align="start">
        {/* A disabled button fires no pointer events, so a wrapper takes the hover. */}
        <span className="inline-flex w-fit">{button}</span>
      </TooltipWrapper>
    )
  }

  const group =
    selected === null
      ? null
      : (worktreesQuery.data?.groups.find((entry) => entry.workspace.path === selected.path) ??
        null)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // Branches and change counts move outside the app, so opening the picker reads them
        // again; the rows keep showing what was cached meanwhile.
        if (next) refresh()
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" className={TRIGGER_CLASS} data-testid="workspace-summary-trigger">
          {selected === null ? (
            <>
              <Folder className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate text-current/70">Choose a folder</span>
            </>
          ) : (
            <WorkspaceSummary
              label={deriveWorkspaceChipLabel({
                workspace: selected,
                mode,
                // The branch the worktree will be on: the existing one, or the name typed.
                draftBranch: worktreeBranchFor(draftSource, draftBranch),
                worktreePath,
                worktrees:
                  worktreesQuery.data === undefined ? null : (group?.worktrees ?? NO_WORKTREES),
              })}
            />
          )}
          <ChevronDown className="size-3.5 shrink-0 text-current" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        align="start"
        collisionPadding={12}
        className="max-h-[min(var(--radix-popover-content-available-height),32rem)] w-[min(92vw,26rem)] max-w-[var(--radix-popover-content-available-width)] overflow-hidden"
        data-testid="workspace-chip-popover"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div
          className="min-h-0 w-full overflow-y-auto overscroll-contain px-3 pt-3 pb-2"
          data-testid="workspace-folder-scroll-region"
        >
          <WorkspaceRows workspaces={workspaces} selectedPath={selected?.path ?? null} />
          {selected === null ? null : (
            <WorkspaceModeSection
              workspace={selected}
              group={group}
              root={worktreesQuery.data?.root ?? ''}
              loading={worktreesQuery.isPending}
              failure={worktreesQuery.isError ? worktreesQuery.error.message : null}
            />
          )}
        </div>
        <div className="shrink-0 px-3" data-testid="workspace-chip-footer">
          <div className="flex items-center justify-between gap-2 border-t border-border/25 py-1.5">
            <Button
              type="button"
              size="sm"
              variant="muted"
              disabled={addWorkspace.isPending}
              data-testid="folder-add"
              onClick={addFolder}
            >
              {addWorkspace.isPending ? (
                <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
              ) : (
                <FolderPlus data-icon="inline-start" />
              )}
              <span className="truncate">Add folder…</span>
            </Button>
            {selected === null ? null : (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="workspace-chip-open"
                className="ml-auto"
                onClick={() => {
                  setOpen(false)
                  // The worktree the chip points at, when it points at one; else the folder.
                  const target =
                    mode === 'existing-worktree' && worktreePath !== null
                      ? worktreePath
                      : selected.path
                  navigateToTabIntent(
                    navigate,
                    workspaceTabIntent(workspaceKeyOf(target)),
                    undefined,
                  )
                }}
              >
                <SquareArrowOutUpRight data-icon="inline-start" />
                Open workspace
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label="Refresh folders and worktrees"
              disabled={workspacesQuery.isFetching || worktreesQuery.isFetching}
              data-testid="workspace-chip-refresh"
              onClick={refresh}
            >
              {workspacesQuery.isFetching || worktreesQuery.isFetching ? (
                <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
              ) : (
                <RefreshCw data-icon="inline-start" />
              )}
              Refresh
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** The collapsed summary: mode glyph, `folder · branch`, and the base of a worktree to be made. */
function WorkspaceSummary(props: {
  readonly label: ReturnType<typeof deriveWorkspaceChipLabel>
}): ReactNode {
  const { label } = props
  return (
    <>
      {label.missing ? (
        <TriangleAlert
          className="size-3.5 shrink-0 text-destructive"
          aria-hidden
          data-testid="workspace-summary-missing"
        />
      ) : null}
      <WorkspaceModeIcon mode={label.icon} className={undefined} />
      <span className="max-w-[min(30vw,11rem)] min-w-0 truncate">{label.folder}</span>
      <span className="shrink-0 text-lg leading-none text-current/70">·</span>
      <span className="flex max-w-[min(44vw,18rem)] min-w-0 flex-1">
        <WorkspaceBranchLabel target={label.target} source={label.source} className={undefined} />
      </span>
    </>
  )
}

/** The folders, one per row: the chosen one checked, each with a remove-from-list action. */
function WorkspaceRows(props: {
  readonly workspaces: ReadonlyArray<Workspace>
  readonly selectedPath: string | null
}): ReactNode {
  const selectWorkspace = useWorkspaceSelectionStore((state) => state.selectWorkspace)
  const removeWorkspace = useWorkspaceRemoveMutation()
  return (
    // A real radio group: Tab lands on the chosen folder and the arrow keys move between them.
    <RadioGroup
      aria-label="Folder"
      value={props.selectedPath ?? ''}
      onValueChange={selectWorkspace}
      className="flex w-full min-w-0 flex-col gap-0.5"
      data-testid="workspace-folder-rows"
    >
      {props.workspaces.map((workspace) => {
        const selected = workspace.path === props.selectedPath
        const removeLabel = `Remove ${workspace.name} from the list`
        return (
          <div
            key={workspace.path}
            className="group flex min-w-0 items-center gap-0.5 rounded-md transition-colors focus-within:bg-accent/50 hover:bg-accent/50"
            data-testid="folder-row"
            data-path={workspace.path}
          >
            <RadioGroupRow
              value={workspace.path}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                {selected ? <Check className="size-4 text-primary" aria-hidden /> : null}
              </span>
              <Folder className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-foreground/90">{workspace.name}</span>
                {workspace.remote === null ? (
                  <StartTruncatedText className="block text-ui-xs text-muted-foreground">
                    {workspace.path}
                  </StartTruncatedText>
                ) : (
                  <span className="truncate text-ui-xs text-muted-foreground">
                    {workspace.remote}
                  </span>
                )}
              </span>
              <span className="inline-flex max-w-[40%] min-w-0 shrink-0 items-center gap-1 text-ui-xs text-muted-foreground">
                <GitBranch className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{workspace.branch ?? 'detached'}</span>
              </span>
            </RadioGroupRow>
            <TooltipWrapper
              label="Remove from list"
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <button
                type="button"
                aria-label={removeLabel}
                data-testid="folder-remove"
                disabled={removeWorkspace.isPending}
                className="mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,color,background-color] outline-none group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-accent/50 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed"
                onClick={() => {
                  // Only the list entry goes; the folder and its worktrees stay on disk.
                  removeWorkspace.mutate(workspace.path, {
                    onSuccess: () => {
                      if (selected) selectWorkspace(null)
                    },
                    onError: (error) => toast.error(error.message),
                  })
                }}
              >
                <CircleMinus className="size-3.5" aria-hidden />
              </button>
            </TooltipWrapper>
          </div>
        )
      })}
    </RadioGroup>
  )
}

/** Local, a new worktree or an existing one, for the chosen folder, and the body of that choice. */
function WorkspaceModeSection(props: {
  readonly workspace: Workspace
  readonly group: WorkspaceWorktrees | null
  readonly root: string
  readonly loading: boolean
  readonly failure: string | null
}): ReactNode {
  const { workspace, group } = props
  const mode = useWorkspaceSelectionStore((state) => state.mode)
  const setMode = useWorkspaceSelectionStore((state) => state.setMode)
  const setDraftBranch = useWorkspaceSelectionStore((state) => state.setDraftBranch)
  const prefix = useSettingsStore((state) => state.worktreeBranchPrefix)
  const worktrees = group?.worktrees ?? NO_WORKTREES

  const chooseMode = (next: WorkspaceMode): void => {
    // The form opens on a name it can create straight away; a name already typed is kept.
    if (next === 'new-worktree' && useWorkspaceSelectionStore.getState().draftBranch === '') {
      setDraftBranch(proposeWorktreeBranch(prefix))
    }
    setMode(next)
  }

  return (
    <div
      className="mt-2 flex min-w-0 flex-col gap-2.5 border-t border-border/25 pt-2.5"
      data-testid="workspace-mode-section"
    >
      <div className="max-w-full overflow-x-auto">
        <SettingsSegmentedControl
          value={mode}
          options={MODE_OPTIONS}
          onChange={chooseMode}
          ariaLabel={`Where work in ${workspace.name} runs`}
          disabled={false}
        />
      </div>
      {mode === 'local' ? (
        <div className="flex min-w-0 flex-col gap-0.5 px-1" data-testid="workspace-mode-local">
          <p className="text-ui-xs text-muted-foreground">
            Work happens in the checkout itself, on{' '}
            <span className="font-medium text-foreground">
              {workspace.branch ?? 'a detached HEAD'}
            </span>
            .
          </p>
          <StartTruncatedText className="block font-mono text-ui-xs text-muted-foreground">
            {workspace.path}
          </StartTruncatedText>
        </div>
      ) : null}
      {mode === 'new-worktree' ? (
        <NewWorktreeForm
          workspace={workspace}
          root={props.root}
          worktrees={worktrees}
          branches={group?.branches ?? NO_BRANCHES}
          remoteBranches={group?.remoteBranches ?? NO_BRANCHES}
        />
      ) : null}
      {mode === 'existing-worktree' ? (
        <ExistingWorktreeList
          worktrees={worktrees.filter((worktree) => !worktree.isMain)}
          loading={props.loading}
          failure={props.failure ?? group?.error ?? null}
        />
      ) : null}
    </div>
  )
}

/** The folder's linked worktrees, with the branch, the path and the change count of each. */
function ExistingWorktreeList(props: {
  readonly worktrees: ReadonlyArray<Worktree>
  readonly loading: boolean
  readonly failure: string | null
}): ReactNode {
  const worktreePath = useWorkspaceSelectionStore((state) => state.worktreePath)
  const selectWorktree = useWorkspaceSelectionStore((state) => state.selectWorktree)
  const [query, setQuery] = useState('')
  const showSearch = props.worktrees.length > EXISTING_WORKTREE_SEARCH_THRESHOLD
  const filtered = filterWorktrees(props.worktrees, showSearch ? query : '')

  if (props.loading) {
    return (
      <div className="flex items-center justify-center gap-2 px-2 py-6 text-ui-sm text-muted-foreground">
        <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
        <span>Loading worktrees…</span>
      </div>
    )
  }
  if (props.failure !== null) {
    return <p className="px-1 text-ui-xs text-destructive">{props.failure}</p>
  }
  if (props.worktrees.length === 0) {
    return (
      <p className="px-1 text-ui-xs text-muted-foreground" data-testid="existing-worktrees-empty">
        No existing worktrees. Make one under New worktree.
      </p>
    )
  }

  return (
    <div className="flex min-w-0 flex-col" data-testid="existing-worktrees">
      {showSearch ? (
        <div className="pb-1">
          <InputGroup className="h-8!" variant="search">
            <InputGroupInput
              value={query}
              placeholder="Search worktrees"
              aria-label="Search worktrees"
              onChange={(event) => setQuery(event.target.value)}
            />
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
          </InputGroup>
        </div>
      ) : null}
      <RadioGroup
        aria-label="Existing worktree"
        value={worktreePath ?? ''}
        onValueChange={selectWorktree}
        // Pinned, not capped, once it can be filtered: a list that shrinks as you type makes
        // the popover jump.
        className={cn(
          'flex flex-col gap-0 overflow-y-auto overscroll-contain',
          showSearch ? 'h-[min(50vh,15rem)]' : 'max-h-[min(50vh,15rem)]',
        )}
      >
        {filtered.length === 0 ? (
          <div className="px-2 py-1.5 text-ui-sm text-muted-foreground">No matching worktrees</div>
        ) : (
          filtered.map((worktree) => {
            const selected = worktree.path === worktreePath
            return (
              <RadioGroupRow
                key={worktree.path}
                value={worktree.path}
                // A worktree whose folder is gone cannot be worked in.
                disabled={worktree.prunable}
                className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-ui-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                data-testid="existing-worktree-row"
                data-path={worktree.path}
              >
                {worktree.locked ? (
                  <Lock className="size-4 shrink-0" aria-hidden />
                ) : (
                  <Split className="size-4 shrink-0 rotate-90" aria-hidden />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{worktreeBranchLabel(worktree)}</span>
                  <StartTruncatedText className="block text-ui-xs text-muted-foreground">
                    {worktree.path}
                  </StartTruncatedText>
                </span>
                <ExistingWorktreeFact worktree={worktree} />
                {selected ? <Check className="size-4 shrink-0 text-primary" aria-hidden /> : null}
              </RadioGroupRow>
            )
          })
        )}
      </RadioGroup>
    </div>
  )
}

function ExistingWorktreeFact(props: { readonly worktree: Worktree }): ReactNode {
  const { worktree } = props
  let fact: string | null = null
  if (worktree.prunable) fact = 'missing'
  else if (worktree.dirtyCount !== null && worktree.dirtyCount > 0) {
    fact = changeCountLabel(worktree.dirtyCount)
  }
  if (fact === null) return null
  return <span className="shrink-0 text-ui-xs text-muted-foreground">{fact}</span>
}
