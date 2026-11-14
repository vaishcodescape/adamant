import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderPlus,
  GitBranch,
  Lock,
  Plus,
  Split,
} from 'lucide-react'
import { toast } from 'sonner'
import { type Workspace, type WorkspaceFolder, type Worktree } from '@adamant/desktop-contract'
import { useCopyText } from '@/components/auth/use-copy-text'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { NewWorktreeForm } from '@/components/worktree/new-worktree-form'
import { useWorkspaceFolderQuery } from '@/hooks/api/use-workspace-files'
import {
  useWorkspaceAddMutation,
  useWorkspacesQuery,
  useWorktreesQuery,
} from '@/hooks/api/use-workspaces'
import { navigateToTabIntent, workspaceTabIntent } from '@/lib/tab-navigation'
import { queryKeys } from '@/lib/query-keys'
import { filesQueryKeys } from '@/lib/query-keys/files'
import { useCompactRelativeTime } from '@/lib/relative-time'
import { cn } from '@/lib/utils'
import { changeCountLabel, worktreeBranchLabel } from '@/lib/worktree/worktree-tier'
import { proposeWorktreeBranch } from '@/lib/worktree/worktree-branch-name'
import { useSettingsStore } from '@/stores/settings/settings-store'
import { workspaceKeyOf } from '@/stores/workspace-view/workspace-panes'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

const NO_WORKTREES: ReadonlyArray<Worktree> = []

/**
 * The checkout under the composer: which folder and branch the next prompt runs in. Opening it
 * lists that folder's worktrees (each is a branch) and the other folders, and re-reads them.
 */
export function ComposerCheckoutSwitcher(props: {
  readonly folderPath: string | null
  /** Shown until the folder read answers, so the line does not blink empty. */
  readonly branch: string | null
}): ReactNode {
  const folderQuery = useWorkspaceFolderQuery(props.folderPath)
  const folder = folderQuery.data
  if (props.folderPath === null) return null
  if (folder === undefined) {
    return <CheckoutLabel name={basename(props.folderPath)} branch={props.branch} />
  }
  return <CheckoutMenu folder={folder} />
}

function CheckoutMenu(props: { readonly folder: WorkspaceFolder }): ReactNode {
  const { folder } = props
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [recentOpen, setRecentOpen] = useState(false)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const workspaces = useWorkspacesQuery()
  const listing = useWorktreesQuery({ enabled: open })
  const addWorkspace = useWorkspaceAddMutation()
  const prefix = useSettingsStore((state) => state.worktreeBranchPrefix)
  const workspace = workspaces.data?.find((entry) => entry.path === folder.workspacePath) ?? null
  const group =
    listing.data?.groups.find((entry) => entry.workspace.path === folder.workspacePath) ?? null
  const worktrees = group?.worktrees ?? NO_WORKTREES
  const recent = (workspaces.data ?? []).filter((entry) => entry.path !== folder.workspacePath)
  const refreshing = listing.isFetching || workspaces.isFetching

  const refresh = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees() })
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(folder.path) })
  }, [folder.path, queryClient])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'r' && event.key !== 'R') return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        target.closest('input, textarea, [contenteditable="true"]') !== null
      ) {
        return
      }
      event.preventDefault()
      refresh()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, refresh])

  const openFolder = (path: string): void => {
    setOpen(false)
    setCreating(false)
    setRecentOpen(false)
    if (path === folder.path) return
    navigateToTabIntent(navigate, workspaceTabIntent(workspaceKeyOf(path)), undefined)
  }

  const addFolder = (): void => {
    addWorkspace.mutate(undefined, {
      onSuccess: (added) => {
        if (added !== null) openFolder(added.path)
      },
      onError: (error) => toast.error(error.message),
    })
  }

  const startCreating = (): void => {
    const selection = useWorkspaceSelectionStore.getState()
    if (selection.draftBranch === '') selection.setDraftBranch(proposeWorktreeBranch(prefix))
    setCreating(true)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setCreating(false)
          setRecentOpen(false)
        }
        // Branches move outside the app; opening reads them again.
        if (next) refresh()
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="mt-1.5 inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-ui-xs text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Checkout ${folder.workspaceName}, ${folder.branch ?? 'detached HEAD'}. Switch worktree or branch`}
          data-testid="composer-checkout-trigger"
        >
          <CheckoutLabel name={folder.workspaceName} branch={folder.branch} />
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        side="top"
        align="start"
        collisionPadding={12}
        className="w-[min(92vw,24rem)] overflow-hidden"
        data-testid="composer-checkout-switcher"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex max-h-[min(70vh,28rem)] min-h-0 flex-col">
          <div className="flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain px-2 pt-2 pb-1">
            <FolderIdentity folder={folder} />
            <div className="flex items-center gap-1 px-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-1.5 text-ui-xs"
                disabled={addWorkspace.isPending}
                data-testid="composer-checkout-add-folder"
                onClick={addFolder}
              >
                {addWorkspace.isPending ? (
                  <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
                ) : (
                  <FolderPlus className="size-3.5" aria-hidden />
                )}
                Add folder
              </Button>
              <button
                type="button"
                className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-ui-xs text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                aria-expanded={recentOpen}
                data-testid="composer-checkout-recent"
                onClick={() => setRecentOpen((value) => !value)}
              >
                Recent {recent.length}
                <ChevronRight
                  className={cn('size-3 transition-transform', recentOpen && 'rotate-90')}
                  aria-hidden
                />
              </button>
            </div>
            {recentOpen ? <RecentFolders folders={recent} onOpen={openFolder} /> : null}
            {creating && workspace !== null ? (
              <div className="rounded-md border border-border/60 p-2.5">
                <NewWorktreeForm
                  workspace={workspace}
                  root={listing.data?.root ?? ''}
                  worktrees={worktrees}
                  branches={group?.branches ?? []}
                  remoteBranches={group?.remoteBranches ?? []}
                  onCreated={(worktree) => openFolder(worktree.path)}
                />
              </div>
            ) : (
              <WorktreeChoices
                worktrees={worktrees}
                currentPath={folder.path}
                loading={listing.isPending}
                failure={listing.error?.message ?? group?.error ?? null}
                canCreate={workspace !== null}
                onOpen={openFolder}
                onCreate={startCreating}
              />
            )}
          </div>
          <SnapshotFooter
            checkedAt={listing.dataUpdatedAt > 0 ? listing.dataUpdatedAt : null}
            refreshing={refreshing}
            onRefresh={refresh}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function CheckoutLabel(props: {
  readonly name: string
  readonly branch: string | null
}): ReactNode {
  return (
    <>
      <span className="truncate">{props.name}</span>
      <span aria-hidden className="shrink-0">
        ·
      </span>
      <GitBranch className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{props.branch ?? 'detached HEAD'}</span>
    </>
  )
}

function FolderIdentity(props: { readonly folder: WorkspaceFolder }): ReactNode {
  const copy = useCopyText()
  return (
    <div className="flex items-center gap-1.5 px-1.5 py-1 text-ui-sm">
      <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate font-medium" title={props.folder.path}>
        {props.folder.name}
      </span>
      <button
        type="button"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={copy.copied ? 'Copied folder path' : 'Copy folder path'}
        data-testid="composer-checkout-copy"
        onClick={() => copy.copy(props.folder.path)}
      >
        {copy.copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  )
}

function RecentFolders(props: {
  readonly folders: ReadonlyArray<Workspace>
  readonly onOpen: (path: string) => void
}): ReactNode {
  if (props.folders.length === 0) {
    return <p className="px-1.5 text-ui-xs text-muted-foreground">No other folders.</p>
  }
  return (
    <ul className="flex flex-col" data-testid="composer-checkout-recent-rows">
      {props.folders.map((workspace) => (
        <li key={workspace.path}>
          <button
            type="button"
            className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-ui-sm outline-none hover:bg-accent focus-visible:bg-accent"
            onClick={() => props.onOpen(workspace.path)}
          >
            <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
            <span className="max-w-[40%] truncate text-ui-xs text-muted-foreground">
              {workspace.branch ?? 'detached'}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function WorktreeChoices(props: {
  readonly worktrees: ReadonlyArray<Worktree>
  readonly currentPath: string
  readonly loading: boolean
  readonly failure: string | null
  readonly canCreate: boolean
  readonly onOpen: (path: string) => void
  readonly onCreate: () => void
}): ReactNode {
  return (
    <div className="flex flex-col gap-1 border-t border-border/40 pt-1">
      <div className="flex items-center justify-between gap-2 px-1.5">
        <span className="text-ui-xs text-muted-foreground">Worktrees</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1.5 text-ui-xs"
          disabled={!props.canCreate}
          data-testid="composer-checkout-new-worktree"
          onClick={props.onCreate}
        >
          <Plus className="size-3.5" aria-hidden />
          New worktree
        </Button>
      </div>
      {props.loading ? (
        <div className="flex items-center justify-center gap-2 py-3 text-ui-sm text-muted-foreground">
          <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
          <span>Loading worktrees…</span>
        </div>
      ) : props.failure !== null ? (
        <p className="px-1.5 text-ui-xs text-destructive">{props.failure}</p>
      ) : (
        <ul className="flex flex-col" data-testid="composer-checkout-worktrees">
          {props.worktrees.map((worktree) => {
            const current = worktree.path === props.currentPath
            const changes = worktree.prunable
              ? 'missing'
              : worktree.dirtyCount !== null && worktree.dirtyCount > 0
                ? changeCountLabel(worktree.dirtyCount)
                : null
            return (
              <li key={worktree.path}>
                <button
                  type="button"
                  disabled={worktree.prunable}
                  aria-current={current ? 'true' : undefined}
                  className={cn(
                    'flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-ui-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-50',
                    current && 'bg-accent/40',
                  )}
                  data-testid="composer-checkout-worktree"
                  onClick={() => props.onOpen(worktree.path)}
                >
                  {worktree.isMain ? (
                    <GitBranch className="size-3.5 shrink-0" aria-hidden />
                  ) : worktree.locked ? (
                    <Lock className="size-3.5 shrink-0" aria-hidden />
                  ) : (
                    <Split className="size-3.5 shrink-0 rotate-90" aria-hidden />
                  )}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">
                      {worktreeBranchLabel(worktree)}
                      {worktree.isMain ? (
                        <span className="text-muted-foreground"> · main checkout</span>
                      ) : null}
                    </span>
                    <StartTruncatedText className="block text-ui-xs text-muted-foreground">
                      {worktree.path}
                    </StartTruncatedText>
                  </span>
                  {changes === null ? null : (
                    <span className="shrink-0 text-ui-xs text-muted-foreground">{changes}</span>
                  )}
                  {current ? (
                    <Check className="size-3.5 shrink-0 text-primary" aria-hidden />
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function SnapshotFooter(props: {
  readonly checkedAt: number | null
  readonly refreshing: boolean
  readonly onRefresh: () => void
}): ReactNode {
  return (
    <div className="flex items-center justify-between gap-2 border-t border-border/40 px-2 py-1.5">
      <SnapshotAge checkedAt={props.checkedAt} refreshing={props.refreshing} />
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-label="Refresh folder details"
        aria-keyshortcuts="R"
        disabled={props.refreshing}
        data-testid="composer-checkout-refresh"
        onClick={props.onRefresh}
      >
        {props.refreshing ? (
          <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
        ) : null}
        Refresh
        <Kbd className="ml-0.5" variant="mono" size="xs">
          R
        </Kbd>
      </Button>
    </div>
  )
}

function SnapshotAge(props: {
  readonly checkedAt: number | null
  readonly refreshing: boolean
}): ReactNode {
  if (props.refreshing) {
    return <span className="text-ui-xs text-muted-foreground">Checking…</span>
  }
  if (props.checkedAt === null) return <span />
  return <SnapshotAgeText checkedAt={props.checkedAt} />
}

function SnapshotAgeText(props: { readonly checkedAt: number }): ReactNode {
  const relative = useCompactRelativeTime(props.checkedAt)
  return (
    <span
      className="text-ui-xs whitespace-nowrap text-muted-foreground"
      data-testid="composer-checkout-snapshot"
    >
      Folder snapshot · {relative}
    </span>
  )
}

function basename(path: string): string {
  return path.split(/[/\\]/).at(-1) ?? path
}
