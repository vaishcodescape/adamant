import { useState, type ReactNode } from 'react'
import {
  CircleMinus,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Lock,
  MoreHorizontal,
  RefreshCw,
  Search,
  SquareArrowOutUpRight,
  Trash2,
} from 'lucide-react'
import { type Workspace, type WorkspaceWorktrees, type Worktree } from '@adamant/desktop-contract'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { GENERAL } from '@/components/settings/panels/general-settings.definitions'
import { WORKTREES } from '@/components/settings/panels/worktrees-settings.definitions'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { SweepWorktreesDialog } from '@/components/worktree/sweep-worktrees-dialog'
import { useOpenWorkspace } from '@/components/worktree/use-open-workspace'
import {
  useRevealPath,
  useWorkspaceAddMutation,
  useWorkspaceRemoveMutation,
  useWorkspacesQuery,
  useWorkspacesRefresh,
  useWorktreeRemoveMutation,
  useWorktreesQuery,
  workspacesAvailable,
} from '@/hooks/api/use-workspaces'
import { navigateToSettingsSection } from '@/lib/settings-navigation'
import { cn } from '@/lib/utils'
import {
  filterWorktrees,
  worktreeBranchLabel,
  worktreeChangesFact,
  worktreeRemoveBlockedReason,
  worktreeTier,
  type WorktreeTier,
} from '@/lib/worktree/worktree-tier'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { useSettingsSearchStore } from '@/stores/settings/settings-search-store'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

// Below this many worktrees the whole list is in view and a search box would only be chrome.
const SEARCH_THRESHOLD = 8

const NO_WORKSPACES: ReadonlyArray<Workspace> = []
const NO_GROUPS: ReadonlyArray<WorkspaceWorktrees> = []

/**
 * Settings ▸ Worktrees: the folders the user added, and every worktree git lists for each, with
 * what stands in the way of removing it. Only a worktree Adamant created, with nothing
 * uncommitted in it, can be removed from here; main checks that again before it runs git.
 */
export function WorktreesSettingsPanel(): ReactNode {
  const compact = useSettingsDensity() === 'compact'
  const workspacesQuery = useWorkspacesQuery()
  const worktreesQuery = useWorktreesQuery({ enabled: true })
  const refresh = useWorkspacesRefresh()
  const [query, setQuery] = useState('')
  const workspaces = workspacesQuery.data ?? NO_WORKSPACES
  const groups = worktreesQuery.data?.groups ?? NO_GROUPS
  const rowCount = groups.reduce((total, group) => total + group.worktrees.length, 0)
  const showSearch = rowCount > SEARCH_THRESHOLD
  const refreshing = workspacesQuery.isFetching || worktreesQuery.isFetching

  return (
    <SettingsPanelShell
      title={WORKTREES.page.label}
      description={WORKTREES.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <FoldersGroup workspaces={workspaces} loading={workspacesQuery.isPending} />
        {workspaces.length === 0 ? null : (
          <>
            <WorktreesToolbar
              root={worktreesQuery.data?.root ?? ''}
              refreshing={refreshing}
              onRefresh={refresh}
              search={showSearch ? { query, onChange: setQuery } : null}
            />
            <WorktreeGroups
              groups={groups}
              query={showSearch ? query : ''}
              loading={worktreesQuery.isPending}
              failure={worktreesQuery.isError ? worktreesQuery.error.message : null}
            />
          </>
        )}
        <p className="px-1 text-ui-xs text-muted-foreground">
          New worktree branches start with the prefix set in{' '}
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            data-testid="worktrees-open-branch-prefix"
            onClick={() => {
              // Armed before navigating, as a settings search result does, so General opens
              // scrolled to the prefix row.
              useSettingsSearchStore
                .getState()
                .requestReveal('general', GENERAL.definitions.branchPrefix.anchor)
              navigateToSettingsSection('general')
            }}
          >
            General
          </Button>
          .
        </p>
      </div>
    </SettingsPanelShell>
  )
}

function useRowPadding(): string {
  return useSettingsDensity() === 'compact' ? 'px-4 py-2.5' : 'px-5 py-4'
}

function StateMessage(props: {
  readonly tone: 'muted' | 'error'
  readonly spinner: boolean
  readonly children: ReactNode
}): ReactNode {
  return (
    <div
      className={cn(
        'flex items-center justify-center gap-2 px-6 py-8 text-center text-ui-sm',
        props.tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      {props.spinner ? (
        <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
      ) : null}
      <span className="max-w-md wrap-anywhere">{props.children}</span>
    </div>
  )
}

/** The `⋯` menu at the end of a row. Its items are the row's own. */
function RowActions(props: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className="absolute top-1/2 right-4 flex -translate-y-1/2 items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={props.label}
            data-testid="worktrees-row-actions-trigger"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max max-w-[min(80vw,14rem)] min-w-32">
          {props.children}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function FoldersGroup(props: {
  readonly workspaces: ReadonlyArray<Workspace>
  readonly loading: boolean
}): ReactNode {
  const { workspaces } = props
  const padding = useRowPadding()
  const addWorkspace = useWorkspaceAddMutation()
  const removeWorkspace = useWorkspaceRemoveMutation()
  const reveal = useRevealPath()
  const openWorkspace = useOpenWorkspace()
  const available = workspacesAvailable()
  const failure = addWorkspace.isError
    ? addWorkspace.error.message
    : removeWorkspace.isError
      ? removeWorkspace.error.message
      : null

  return (
    <SettingsGroup
      group={WORKTREES.definitions.folders}
      showTitle
      tone="default"
      dataTestId="settings-worktrees-folders"
      fill={false}
    >
      {props.loading ? (
        <StateMessage tone="muted" spinner>
          Loading folders…
        </StateMessage>
      ) : null}
      {!props.loading && workspaces.length === 0 ? (
        <StateMessage tone="muted" spinner={false}>
          No folders yet. Add a repository folder to create worktrees from it.
        </StateMessage>
      ) : null}
      {workspaces.map((workspace) => (
        <div
          key={workspace.path}
          className={cn(
            'relative flex items-center gap-3 border-b border-border/40 transition-colors hover:bg-accent/30',
            padding,
          )}
          data-testid="worktrees-folder-row"
          data-path={workspace.path}
        >
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1 space-y-1 pr-10">
            <p className="flex min-w-0 items-baseline gap-2">
              <span className="truncate font-medium text-foreground">{workspace.name}</span>
              {workspace.remote === null ? null : (
                <span className="truncate text-ui-xs text-muted-foreground">
                  {workspace.remote}
                </span>
              )}
            </p>
            <div className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
              <span className="inline-flex max-w-[45%] min-w-0 shrink-0 items-center gap-1">
                <GitBranch className="size-3 shrink-0" aria-hidden />
                <span className="truncate font-mono">{workspace.branch ?? 'detached HEAD'}</span>
              </span>
              <StartTruncatedText className="block min-w-0 flex-1">
                {workspace.path}
              </StartTruncatedText>
            </div>
          </div>
          <RowActions label={`Actions for ${workspace.name}`}>
            <DropdownMenuItem
              className="gap-2"
              data-testid="worktrees-folder-open"
              onSelect={() => openWorkspace(workspace.path)}
            >
              <SquareArrowOutUpRight className="size-3.5" aria-hidden />
              Open workspace
            </DropdownMenuItem>
            <DropdownMenuItem
              className="gap-2"
              data-testid="worktrees-folder-reveal"
              onSelect={() => reveal(workspace.path)}
            >
              <FolderOpen className="size-3.5" aria-hidden />
              Reveal
            </DropdownMenuItem>
            <DropdownMenuItem
              className="gap-2"
              data-testid="worktrees-folder-remove"
              onSelect={() => {
                // Only the list entry goes; the folder and its worktrees stay on disk.
                removeWorkspace.mutate(workspace.path, {
                  onSuccess: () => {
                    const selection = useWorkspaceSelectionStore.getState()
                    if (selection.workspacePath === workspace.path) selection.selectWorkspace(null)
                  },
                })
              }}
            >
              <CircleMinus className="size-3.5" aria-hidden />
              Remove from list
            </DropdownMenuItem>
          </RowActions>
        </div>
      ))}
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5', padding)}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!available || addWorkspace.isPending}
          data-testid="worktrees-add-folder"
          onClick={() => addWorkspace.mutate()}
        >
          {addWorkspace.isPending ? (
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          ) : (
            <FolderPlus data-icon="inline-start" />
          )}
          Add folder
        </Button>
        {available ? null : (
          <p className="text-ui-xs text-muted-foreground">
            Folders are available in the desktop app.
          </p>
        )}
        {failure === null ? null : (
          <p role="alert" className="min-w-0 text-ui-xs font-medium text-destructive">
            {failure}
          </p>
        )}
      </div>
    </SettingsGroup>
  )
}

/** Where new worktrees go, the refresh that re-reads git, and search once the list is long. */
function WorktreesToolbar(props: {
  readonly root: string
  readonly refreshing: boolean
  readonly onRefresh: () => void
  readonly search: { readonly query: string; readonly onChange: (query: string) => void } | null
}): ReactNode {
  const { search } = props
  const [sweeping, setSweeping] = useState(false)
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="worktrees-toolbar">
      <SweepWorktreesDialog open={sweeping} onOpenChange={setSweeping} />
      <div className="flex max-w-full flex-wrap items-center gap-2 px-1">
        <p className="flex min-w-0 flex-1 items-baseline gap-1.5 text-ui-xs text-muted-foreground">
          <span className="shrink-0">New worktrees go under</span>
          {props.root.length === 0 ? null : (
            <StartTruncatedText className="block min-w-0 font-mono text-foreground/85">
              {props.root}
            </StartTruncatedText>
          )}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.refreshing}
          aria-label="Refresh worktrees"
          data-testid="worktrees-refresh"
          onClick={props.onRefresh}
        >
          {props.refreshing ? (
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          ) : (
            <RefreshCw className="size-4" />
          )}
          <span>Refresh</span>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          data-testid="worktrees-sweep"
          onClick={() => setSweeping(true)}
        >
          <Trash2 className="size-4" />
          <span>Sweep worktrees…</span>
        </Button>
      </div>
      {search === null ? null : (
        <InputGroup variant="search">
          <InputGroupInput
            type="search"
            value={search.query}
            placeholder="Search branch or path"
            aria-label="Search worktrees"
            onChange={(event) => search.onChange(event.target.value)}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
        </InputGroup>
      )}
    </div>
  )
}

function WorktreeGroups(props: {
  readonly groups: ReadonlyArray<WorkspaceWorktrees>
  readonly query: string
  readonly loading: boolean
  readonly failure: string | null
}): ReactNode {
  const remove = useWorktreeRemoveMutation()
  const reveal = useRevealPath()
  // The dialog keeps its last target while it closes, so its text does not blank mid-animation.
  const [target, setTarget] = useState<Worktree | null>(null)
  const [confirming, setConfirming] = useState(false)

  if (props.loading || props.failure !== null) {
    return (
      <div className="overflow-clip rounded-lg border border-border/60 bg-card/40">
        {props.failure === null ? (
          <StateMessage tone="muted" spinner>
            Loading worktrees…
          </StateMessage>
        ) : (
          <StateMessage tone="error" spinner={false}>
            {props.failure}
          </StateMessage>
        )}
      </div>
    )
  }

  const filtering = props.query.trim().length > 0
  const visible = props.groups
    .map((group) => ({ group, worktrees: filterWorktrees(group.worktrees, props.query) }))
    // A folder with no match is hidden while searching; one git could not read always shows why.
    .filter((entry) => !filtering || entry.worktrees.length > 0 || entry.group.error !== null)

  // The freshest reading of the worktree in the dialog: a refetch may have changed its count.
  const live =
    target === null
      ? null
      : (props.groups
          .flatMap((group) => group.worktrees)
          .find((worktree) => worktree.path === target.path) ?? target)

  const blocked = live === null ? null : worktreeRemoveBlockedReason(live)

  const requestRemove = (worktree: Worktree): void => {
    remove.reset()
    setTarget(worktree)
    setConfirming(true)
  }

  return (
    <>
      {visible.length === 0 ? (
        <div className="overflow-clip rounded-lg border border-border/60 bg-card/40">
          <StateMessage tone="muted" spinner={false}>
            No worktrees match “{props.query.trim()}”.
          </StateMessage>
        </div>
      ) : null}
      {visible.map(({ group, worktrees }) => (
        <SettingsGroup
          key={group.workspace.path}
          // The definition names the kind of card; the card itself is named after its folder.
          group={{
            ...WORKTREES.definitions.worktrees,
            label: `Worktrees in ${group.workspace.name}`,
          }}
          showTitle
          titleStatus={
            <span className="font-normal tabular-nums" data-testid="worktrees-group-count">
              {group.worktrees.length}
            </span>
          }
          tone="default"
          dataTestId="settings-worktrees-group"
          fill={false}
        >
          {group.error === null ? null : (
            <StateMessage tone="error" spinner={false}>
              {group.error}
            </StateMessage>
          )}
          {worktrees.map((worktree) => (
            <WorktreeRow
              key={worktree.path}
              worktree={worktree}
              onReveal={reveal}
              onRemove={requestRemove}
            />
          ))}
        </SettingsGroup>
      ))}
      <ConfirmDestructiveDialog
        open={confirming && live !== null}
        onOpenChange={setConfirming}
        title="Remove this worktree?"
        description={live === null ? '' : <RemoveDescription worktree={live} />}
        cascadeSummary={null}
        actionLabel="Remove worktree"
        isPending={remove.isPending}
        blockedReason={blocked}
        onConfirm={() => {
          if (live === null) return
          remove.mutate(live.path, {
            onSuccess: () => {
              setConfirming(false)
              // The chip was pointing at this worktree; it falls back to the checkout.
              const selection = useWorkspaceSelectionStore.getState()
              if (selection.worktreePath === live.path && selection.mode === 'existing-worktree') {
                selection.setMode('local')
              }
            },
          })
        }}
      >
        {/* Main's refusal, unless the refreshed row already says the same thing above. */}
        {remove.isError && blocked === null ? (
          <p
            role="alert"
            className="px-5 pb-5 text-ui-sm leading-relaxed font-medium wrap-anywhere text-destructive"
            data-testid="worktrees-remove-error"
          >
            {remove.error.message}
          </p>
        ) : null}
      </ConfirmDestructiveDialog>
    </>
  )
}

function RemoveDescription(props: { readonly worktree: Worktree }): ReactNode {
  const { worktree } = props
  const branch =
    worktree.branch === null ? null : (
      <>
        {' '}
        The branch <span className="font-medium text-foreground">{worktree.branch}</span> is kept.
      </>
    )
  if (worktree.prunable) {
    return <>Its folder is already gone. This clears the record git still keeps of it.{branch}</>
  }
  return (
    <>
      This deletes the folder <span className="font-mono text-foreground">{worktree.path}</span>,
      including ignored files in it such as .env or node_modules.{branch}
    </>
  )
}

const TIER_BADGE: Readonly<
  Record<
    WorktreeTier,
    {
      readonly variant: 'outline' | 'muted' | 'success' | 'warning'
      readonly className: string | undefined
    }
  >
> = {
  checkout: { variant: 'outline', className: 'bg-foreground/8 text-muted-foreground' },
  clean: { variant: 'success', className: undefined },
  changes: { variant: 'warning', className: undefined },
  // Dashed for the two that are not a settled reading of a folder on disk.
  missing: { variant: 'outline', className: 'border-dashed text-muted-foreground' },
  unknown: {
    variant: 'outline',
    className: 'border-dashed border-warning/40 bg-warning/5 text-warning-foreground',
  },
  locked: { variant: 'muted', className: undefined },
  external: { variant: 'muted', className: undefined },
}

/** The pill a row leads with. It always carries text: the tone alone never says the tier. */
function WorktreeTierPill(props: { readonly worktree: Worktree }): ReactNode {
  const view = worktreeTier(props.worktree)
  const style = TIER_BADGE[view.tier]
  return (
    <TooltipWrapper label={view.tooltip} side="top" sideOffset={undefined} align="center">
      <Badge
        variant={style.variant}
        className={style.className}
        data-testid="worktree-tier-pill"
        data-tier={view.tier}
      >
        {view.tier === 'locked' ? <Lock className="size-3" aria-hidden /> : null}
        {view.label}
      </Badge>
    </TooltipWrapper>
  )
}

function WorktreeRow(props: {
  readonly worktree: Worktree
  readonly onReveal: (path: string) => void
  readonly onRemove: (worktree: Worktree) => void
}): ReactNode {
  const { worktree } = props
  const padding = useRowPadding()
  const branch = worktreeBranchLabel(worktree)
  const fact = worktreeChangesFact(worktree)
  // Offered for every worktree Adamant created; the dialog says why when it cannot go through.
  const removable = worktree.managed && !worktree.isMain
  const openWorkspace = useOpenWorkspace()
  return (
    <div
      data-testid="worktree-row"
      data-path={worktree.path}
      className={cn(
        'group/worktree-row relative flex items-center gap-3 border-b border-border/30 transition-colors last:border-b-0 hover:bg-accent/30',
        padding,
      )}
    >
      <div className="min-w-0 flex-1 space-y-1 pr-10">
        <p className="font-mono text-ui-sm font-medium wrap-anywhere whitespace-normal text-foreground">
          {branch}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <WorktreeTierPill worktree={worktree} />
          {fact === null ? null : <span className="text-ui-xs text-muted-foreground">{fact}</span>}
        </div>
        <StartTruncatedText className="block text-ui-xs text-muted-foreground">
          {worktree.path}
        </StartTruncatedText>
      </div>
      <RowActions label={`Worktree actions for ${branch}`}>
        <DropdownMenuItem
          className="gap-2"
          data-testid="worktree-row-open"
          // A worktree whose directory is gone has nothing to open.
          disabled={worktree.prunable}
          onSelect={() => openWorkspace(worktree.path)}
        >
          <SquareArrowOutUpRight className="size-3.5" aria-hidden />
          Open workspace
        </DropdownMenuItem>
        <DropdownMenuItem
          className="gap-2"
          data-testid="worktree-row-reveal"
          // There is no folder to show for a worktree whose directory is gone.
          disabled={worktree.prunable}
          onSelect={() => props.onReveal(worktree.path)}
        >
          <FolderOpen className="size-3.5" aria-hidden />
          Reveal
        </DropdownMenuItem>
        {removable ? (
          <DropdownMenuItem
            className="gap-2"
            variant="destructive"
            data-testid="worktree-row-remove"
            aria-haspopup="dialog"
            onSelect={() => props.onRemove(worktree)}
          >
            <Trash2 className="size-3.5" aria-hidden />
            Remove worktree
          </DropdownMenuItem>
        ) : null}
      </RowActions>
    </div>
  )
}
