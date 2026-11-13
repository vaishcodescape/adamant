import { useState, type ReactNode } from 'react'
import {
  CheckCheck,
  FileDiff,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  SquareTerminal,
  Trash2,
} from 'lucide-react'
import { type ChangeStatus, type ChangedFile, type DiffScope } from '@adamant/desktop-contract'
import { GitCommitBox } from '@/components/workspace/git-commit-box'
import { type WorkspaceActions } from '@/components/workspace/use-workspace-actions'
import { PANEL_NOTE_CLASS } from '@/components/workspace/workspace-empty'
import { SweepWorktreesDialog } from '@/components/worktree/sweep-worktrees-dialog'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import {
  useWorkspaceFilesRefresh,
  useWorkspaceFolderQuery,
  useWorkspaceStatusQuery,
} from '@/hooks/api/use-workspace-files'
import { useStageFiles } from '@/hooks/api/use-workspace-git'
import { cn } from '@/lib/utils'

export const STATUS_WORD: Readonly<Record<ChangeStatus, string>> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Conflict',
  '?': 'Untracked',
}

// The letters a reader knows from their editor: U for a new file, ! for a conflict.
export const STATUS_LETTER: Readonly<Record<ChangeStatus, string>> = {
  A: 'A',
  M: 'M',
  D: 'D',
  R: 'R',
  C: 'C',
  T: 'T',
  U: '!',
  '?': 'U',
}

export const STATUS_CLASS: Readonly<Record<ChangeStatus, string>> = {
  A: 'text-success',
  M: 'text-warning-foreground',
  D: 'text-destructive',
  R: 'text-info',
  C: 'text-info',
  T: 'text-warning-foreground',
  U: 'text-destructive',
  '?': 'text-success',
}

const ROW_CLASS =
  'flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-0.5 text-left text-ui-sm transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring active:press-scrim'
const STAT_CLASS = 'shrink-0 text-ui-xs font-medium tabular-nums'

export function totals(files: ReadonlyArray<ChangedFile>): { added: number; removed: number } {
  return {
    added: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
    removed: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
  }
}

/** How many changed files the rail's icon counts: each path once, whichever side it is on. */
export function changedFileCount(status: {
  readonly staged: ReadonlyArray<ChangedFile>
  readonly changed: ReadonlyArray<ChangedFile>
  readonly untracked: ReadonlyArray<ChangedFile>
}): number {
  return new Set(
    [...status.staged, ...status.changed, ...status.untracked].map((file) => file.path),
  ).size
}

/** The Changes header's buttons: show every change, refresh, and the menu. */
export function ChangesPanelActions(props: {
  readonly folderPath: string
  readonly actions: WorkspaceActions
}): ReactNode {
  const { actions, folderPath } = props
  const status = useWorkspaceStatusQuery(folderPath)
  const refresh = useWorkspaceFilesRefresh()
  const [sweeping, setSweeping] = useState(false)
  return (
    <>
      <TooltipWrapper label="Show every change" side="bottom" sideOffset={4} align="end">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Show every change"
          data-testid="workspace-changes-all"
          onClick={() => actions.openChanges('unstaged', null)}
        >
          <FileDiff className="size-4" />
        </Button>
      </TooltipWrapper>
      <DropdownMenu>
        <TooltipWrapper label="More Changes actions" side="bottom" sideOffset={4} align="end">
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="More Changes actions"
              data-testid="workspace-changes-menu"
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem disabled={status.isFetching} onSelect={() => refresh(folderPath)}>
            <RefreshCw aria-hidden />
            Refresh
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={actions.newTerminal}>
            <SquareTerminal aria-hidden />
            Open in terminal here
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            aria-haspopup="dialog"
            data-testid="workspace-sweep-open"
            onSelect={() => setSweeping(true)}
          >
            <Trash2 aria-hidden />
            Sweep worktrees…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SweepWorktreesDialog open={sweeping} onOpenChange={setSweeping} />
    </>
  )
}

/** The header's totals across every changed file. */
export function ChangesPanelSummary(props: { readonly folderPath: string }): ReactNode {
  const status = useWorkspaceStatusQuery(props.folderPath)
  if (status.data === undefined) return null
  const all = [...status.data.staged, ...status.data.changed, ...status.data.untracked]
  if (all.length === 0) return null
  const { added, removed } = totals(all)
  return (
    <span className="flex shrink-0 items-center gap-1">
      <span className={cn(STAT_CLASS, 'text-success')}>+{added}</span>
      <span className={cn(STAT_CLASS, 'text-destructive')}>−{removed}</span>
    </span>
  )
}

/**
 * The folder's uncommitted changes in three groups, as git reports them, under a box that
 * commits what is staged. A row opens that file's diff, on the side of the index the group is;
 * its button stages or unstages it, and each group's header does the same for all of it.
 * Nothing here discards a change: staging and unstaging only move it in or out of the index.
 */
export function ChangesPanel(props: {
  readonly folderPath: string
  readonly actions: WorkspaceActions
}): ReactNode {
  const status = useWorkspaceStatusQuery(props.folderPath)
  const folder = useWorkspaceFolderQuery(props.folderPath)
  const refresh = useWorkspaceFilesRefresh()
  const stage = useStageFiles(props.folderPath)
  if (status.isPending) {
    return (
      <div aria-hidden className="flex flex-col gap-0.5 pt-1">
        {['w-28', 'w-36', 'w-24'].map((width) => (
          <div key={width} className="flex h-7 items-center gap-2 px-2">
            <Skeleton className="size-3 shrink-0" />
            <Skeleton className={cn('h-3', width)} />
          </div>
        ))}
      </div>
    )
  }
  if (status.isError) {
    return (
      <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
        <p role="alert" className="text-ui-sm text-pretty text-destructive">
          {status.error.message}
        </p>
        <Button type="button" variant="outline" size="xs" onClick={() => refresh(props.folderPath)}>
          Try again
        </Button>
      </div>
    )
  }
  const { staged, changed, untracked, truncated } = status.data
  const commitBox = (
    <GitCommitBox
      folderPath={props.folderPath}
      branch={folder.data?.branch ?? null}
      stagedCount={staged.length}
    />
  )
  if (staged.length + changed.length + untracked.length === 0) {
    return (
      <div className="flex flex-col gap-2 pt-1">
        {commitBox}
        <div className="flex flex-col items-center gap-2 py-4">
          <p className={cn(PANEL_NOTE_CLASS, 'py-0')}>No changes</p>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={status.isFetching}
            onClick={() => refresh(props.folderPath)}
          >
            {status.isFetching ? (
              <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
            ) : (
              <RefreshCw data-icon="inline-start" />
            )}
            Refresh
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div data-testid="workspace-changes-panel" className="flex flex-col gap-2 pt-1">
      {commitBox}
      <ChangeGroup
        title="Staged"
        scope="staged"
        files={staged}
        actions={props.actions}
        pending={stage.isPending}
        onStage={(paths) => stage.mutate({ paths, stage: false })}
      />
      <ChangeGroup
        title="Changed"
        scope="unstaged"
        files={changed}
        actions={props.actions}
        pending={stage.isPending}
        onStage={(paths) => stage.mutate({ paths, stage: true })}
      />
      <ChangeGroup
        title="Untracked"
        scope="unstaged"
        files={untracked}
        actions={props.actions}
        pending={stage.isPending}
        onStage={(paths) => stage.mutate({ paths, stage: true })}
      />
      {truncated ? (
        <p className="px-2 text-ui-xs text-muted-foreground">
          There are more changed files than this list shows.
        </p>
      ) : null}
    </div>
  )
}

/** The paths a stage or unstage of these files must name: a rename's old path goes too. */
function pathsOf(files: ReadonlyArray<ChangedFile>): string[] {
  return files.flatMap((file) =>
    file.previousPath === null ? [file.path] : [file.path, file.previousPath],
  )
}

function ChangeGroup(props: {
  readonly title: string
  readonly scope: DiffScope
  readonly files: ReadonlyArray<ChangedFile>
  readonly actions: WorkspaceActions
  readonly pending: boolean
  /** Stage the paths (Changed, Untracked) or unstage them (Staged). */
  readonly onStage: (paths: string[]) => void
}): ReactNode {
  const { files, scope, actions } = props
  if (files.length === 0) return null
  const staging = scope === 'unstaged'
  const groupLabel = staging
    ? `Stage every ${props.title.toLowerCase()} file`
    : 'Unstage everything'
  return (
    <section aria-label={props.title} className="flex flex-col">
      <div className="flex h-7 items-center gap-1 pr-1 pl-2">
        <h3 className="min-w-0 flex-1 truncate text-ui-xs font-medium text-muted-foreground">
          {props.title}
          <span className="ml-1.5 font-normal tabular-nums">{files.length}</span>
        </h3>
        <TooltipWrapper
          label={`Diff of every ${props.title.toLowerCase()} file`}
          side="top"
          sideOffset={4}
          align="end"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Diff of every ${props.title.toLowerCase()} file`}
            className="size-6"
            onClick={() => actions.openChanges(scope, null)}
          >
            <FileDiff className="size-3.5" />
          </Button>
        </TooltipWrapper>
        <TooltipWrapper label={groupLabel} side="top" sideOffset={4} align="end">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={groupLabel}
            data-testid={`workspace-changes-${staging ? 'stage' : 'unstage'}-all`}
            className="size-6"
            disabled={props.pending}
            onClick={() => props.onStage(pathsOf(files))}
          >
            {staging ? <Plus className="size-3.5" /> : <Minus className="size-3.5" />}
          </Button>
        </TooltipWrapper>
      </div>
      <ul className="flex flex-col">
        {files.map((file) => (
          <li key={`${file.status}:${file.path}`} className="group/change flex items-center">
            <button
              type="button"
              data-testid="workspace-change-row"
              data-status={file.status}
              aria-label={`${file.path}, ${STATUS_WORD[file.status]}`}
              onClick={() => actions.openChanges(scope, file.path)}
              className={cn(ROW_CLASS, 'min-w-0 flex-1 pr-8')}
            >
              <TooltipWrapper
                label={STATUS_WORD[file.status]}
                side="left"
                sideOffset={4}
                align="center"
              >
                <span
                  aria-hidden
                  className={cn(
                    'w-3 shrink-0 text-center font-mono text-ui-xs font-semibold',
                    STATUS_CLASS[file.status],
                  )}
                >
                  {STATUS_LETTER[file.status]}
                </span>
              </TooltipWrapper>
              <StartTruncatedText className="block min-w-0 flex-1 font-mono text-code-xs">
                {file.previousPath === null ? file.path : `${file.previousPath} → ${file.path}`}
              </StartTruncatedText>
              {file.additions === null ? null : (
                <span className={cn(STAT_CLASS, 'text-success')}>+{file.additions}</span>
              )}
              {file.deletions === null ? null : (
                <span className={cn(STAT_CLASS, 'text-destructive')}>−{file.deletions}</span>
              )}
            </button>
            <RowStageButton
              file={file}
              staging={staging}
              disabled={props.pending}
              onClick={() => props.onStage(pathsOf([file]))}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * A row's stage or unstage button, laid over the row's end and shown on hover or keyboard focus.
 * A conflicted file is staged as "Mark resolved", which is what staging it tells git.
 */
function RowStageButton(props: {
  readonly file: ChangedFile
  readonly staging: boolean
  readonly disabled: boolean
  readonly onClick: () => void
}): ReactNode {
  const { file, staging } = props
  const conflict = file.status === 'U'
  const label =
    conflict && staging
      ? `Mark ${file.path} resolved`
      : `${staging ? 'Stage' : 'Unstage'} ${file.path}`
  const Icon = conflict && staging ? CheckCheck : staging ? Plus : Minus
  return (
    <TooltipWrapper
      label={conflict && staging ? 'Mark resolved' : staging ? 'Stage' : 'Unstage'}
      side="top"
      sideOffset={4}
      align="end"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        data-testid="workspace-change-stage"
        disabled={props.disabled}
        onClick={props.onClick}
        className="-ml-7 size-6 shrink-0 bg-sidebar opacity-0 group-focus-within/change:opacity-100 group-hover/change:opacity-100 focus-visible:opacity-100"
      >
        <Icon className="size-3.5" />
      </Button>
    </TooltipWrapper>
  )
}
