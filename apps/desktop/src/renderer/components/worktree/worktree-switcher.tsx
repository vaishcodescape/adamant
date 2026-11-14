import { useState, type ReactNode } from 'react'
import { Check, ChevronDown, GitBranch, Lock, Plus, Split } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { type WorkspaceFolder, type Worktree } from '@adamant/desktop-contract'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { NewWorktreeForm } from '@/components/worktree/new-worktree-form'
import {
  useWorkspacesQuery,
  useWorkspacesRefresh,
  useWorktreesQuery,
} from '@/hooks/api/use-workspaces'
import { navigateToTabIntent, workspaceTabIntent } from '@/lib/tab-navigation'
import { cn } from '@/lib/utils'
import { proposeWorktreeBranch } from '@/lib/worktree/worktree-branch-name'
import { changeCountLabel, worktreeBranchLabel } from '@/lib/worktree/worktree-tier'
import { useSettingsStore } from '@/stores/settings/settings-store'
import { workspaceKeyOf } from '@/stores/workspace-view/workspace-panes'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

const NO_WORKTREES: ReadonlyArray<Worktree> = []

/**
 * The branch in the workspace header, as a switcher: the folder's own checkout and each of its
 * worktrees, any of which opens in its own workspace tab (editor, terminals and agent all follow
 * the folder), and a form to make a new one. Each worktree is its own folder, so an agent asked
 * there works on that branch and its changes come back there.
 */
export function WorktreeSwitcher(props: { readonly folder: WorkspaceFolder }): ReactNode {
  const { folder } = props
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const navigate = useNavigate()
  const refresh = useWorkspacesRefresh()
  const workspaces = useWorkspacesQuery()
  const listing = useWorktreesQuery({ enabled: open })
  const prefix = useSettingsStore((state) => state.worktreeBranchPrefix)
  const workspace = workspaces.data?.find((entry) => entry.path === folder.workspacePath) ?? null
  const group =
    listing.data?.groups.find((entry) => entry.workspace.path === folder.workspacePath) ?? null
  const worktrees = group?.worktrees ?? NO_WORKTREES

  const openFolder = (path: string): void => {
    setOpen(false)
    setCreating(false)
    if (path === folder.path) return
    navigateToTabIntent(navigate, workspaceTabIntent(workspaceKeyOf(path)), undefined)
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
        if (!next) setCreating(false)
        // Branches and change counts move outside the app; opening reads them again.
        if (next) refresh()
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-ui-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 data-[state=open]:bg-accent/50"
          aria-label={`Branch ${folder.branch ?? 'detached HEAD'}. Switch branch or worktree`}
          data-testid="worktree-switcher-trigger"
        >
          {folder.isWorktree ? (
            <Split className="size-3.5 rotate-90" aria-hidden />
          ) : (
            <GitBranch className="size-3.5" aria-hidden />
          )}
          <span className="max-w-48 truncate">{folder.branch ?? 'detached HEAD'}</span>
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        align="start"
        collisionPadding={12}
        className="w-[min(92vw,24rem)] max-w-[var(--radix-popover-content-available-width)] overflow-hidden"
        data-testid="worktree-switcher"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex max-h-[min(70vh,32rem)] min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain p-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-ui-xs font-medium text-muted-foreground">
              Worktrees of {folder.workspaceName}
            </span>
            {creating ? null : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-ui-xs"
                data-testid="worktree-switcher-new"
                disabled={workspace === null}
                onClick={startCreating}
              >
                <Plus className="size-3.5" aria-hidden />
                New worktree
              </Button>
            )}
          </div>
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
          ) : null}
          <WorktreeRows
            worktrees={worktrees}
            currentPath={folder.path}
            loading={listing.isPending}
            failure={listing.error?.message ?? group?.error ?? null}
            onOpen={openFolder}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function WorktreeRows(props: {
  readonly worktrees: ReadonlyArray<Worktree>
  readonly currentPath: string
  readonly loading: boolean
  readonly failure: string | null
  readonly onOpen: (path: string) => void
}): ReactNode {
  if (props.loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-4 text-ui-sm text-muted-foreground">
        <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
        <span>Loading worktrees…</span>
      </div>
    )
  }
  if (props.failure !== null)
    return <p className="px-1 text-ui-xs text-destructive">{props.failure}</p>
  return (
    <ul className="flex flex-col" data-testid="worktree-switcher-rows">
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
                'flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-ui-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent',
                current && 'bg-accent/40',
              )}
              data-testid="worktree-switcher-row"
              data-path={worktree.path}
              onClick={() => props.onOpen(worktree.path)}
            >
              {worktree.isMain ? (
                <GitBranch className="size-4 shrink-0" aria-hidden />
              ) : worktree.locked ? (
                <Lock className="size-4 shrink-0" aria-hidden />
              ) : (
                <Split className="size-4 shrink-0 rotate-90" aria-hidden />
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
              {current ? <Check className="size-4 shrink-0 text-primary" aria-hidden /> : null}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
