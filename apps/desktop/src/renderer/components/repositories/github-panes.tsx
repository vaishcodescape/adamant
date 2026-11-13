import { useMemo, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronDown,
  CircleDot,
  Copy,
  ExternalLink,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  type MergeMethod,
  type PullRequestCheckState,
  type PullRequestDetail,
} from '@adamant/desktop-contract'
import { DIFF_NOTE_CLASS, DiffFileSection } from '@/components/workspace-shell/diff-view'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import {
  useMergePullRequest,
  usePullRequest,
  useRepositoryCommit,
} from '@/hooks/api/use-repository-github'
import { bridgeMessage } from '@/lib/api/data-client'
import { parseUnifiedDiff } from '@/lib/diff/parse-unified-diff'
import {
  ago,
  groupCommitsByDay,
  mergeNotes,
  type TimelineCommit,
} from '@/lib/github/pull-request-view'
import { cn } from '@/lib/utils'

export function CommitTimeline(props: {
  readonly commits: ReadonlyArray<TimelineCommit>
  readonly order: 'newest' | 'oldest'
  readonly onOpen: (sha: string) => void
}): ReactNode {
  const groups = useMemo(
    () => groupCommitsByDay(props.commits, props.order),
    [props.commits, props.order],
  )
  return (
    <ol className="flex flex-col gap-3" data-testid="commit-timeline">
      {groups.map((group) => (
        <li key={group.day} className="flex flex-col gap-1.5">
          <h3 className="flex items-center gap-2 px-1 text-ui-xs text-muted-foreground">
            <GitCommitHorizontal className="size-3.5" aria-hidden />
            Commits on {group.day}
          </h3>
          <ul className="flex flex-col divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70">
            {group.commits.map((commit) => (
              <li key={commit.sha}>
                <button
                  type="button"
                  onClick={() => props.onOpen(commit.sha)}
                  className="flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:bg-muted/50"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-ui-sm font-medium">{commit.subject}</span>
                    <span className="truncate text-ui-xs text-muted-foreground">
                      {commit.author} committed {ago(commit.date)}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-code-xs text-muted-foreground ring-1 ring-border ring-inset">
                    {commit.sha.slice(0, 7)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  )
}

function DiffList(props: { readonly diff: string; readonly truncated: boolean }): ReactNode {
  const files = useMemo(() => parseUnifiedDiff(props.diff), [props.diff])
  const additions = files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0)
  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui-xs text-muted-foreground">
        Showing {files.length} changed {files.length === 1 ? 'file' : 'files'} with{' '}
        <span className="text-success">{additions} additions</span> and{' '}
        <span className="text-destructive">{deletions} deletions</span>
      </p>
      <div className="overflow-hidden rounded-lg border border-border/70">
        {files.length === 0 ? (
          <p className={DIFF_NOTE_CLASS}>No file changes.</p>
        ) : (
          files.map((file, index) => (
            <DiffFileSection
              key={`${file.path}:${String(index)}`}
              file={file}
              additions={file.additions}
              deletions={file.deletions}
            />
          ))
        )}
        {props.truncated ? (
          <p className={DIFF_NOTE_CLASS}>
            The diff is too large to show in full. The rest is on GitHub.
          </p>
        ) : null}
      </div>
    </div>
  )
}

function SecondaryGitHubLink(props: { readonly url: string }): ReactNode {
  return (
    <Button asChild size="xs" variant="ghost">
      <a href={props.url} target="_blank" rel="noreferrer">
        <ExternalLink />
        GitHub
      </a>
    </Button>
  )
}

function Loading(): ReactNode {
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <Skeleton className="h-7 w-2/3" />
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-40 w-full" />
    </div>
  )
}

function Failed(props: { readonly error: unknown; readonly fallback: string }): ReactNode {
  return (
    <p role="alert" className="text-ui-sm text-destructive">
      {bridgeMessage(props.error, props.fallback)}
    </p>
  )
}

export function CommitDetailPane(props: {
  readonly repositoryId: string
  readonly sha: string
}): ReactNode {
  const commit = useRepositoryCommit(props.repositoryId, props.sha)
  if (commit.isPending) return <Loading />
  if (commit.isError) return <Failed error={commit.error} fallback="Could not load the commit." />
  const detail = commit.data
  const [subject, ...rest] = detail.message.split('\n')
  const body = rest.join('\n').trim()
  return (
    <div className="flex flex-col gap-4" data-testid="commit-detail">
      <header className="flex flex-col gap-2 rounded-lg border border-border/70 p-4">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-ui-lg font-medium text-pretty">{subject}</h1>
          <SecondaryGitHubLink url={detail.url} />
        </div>
        {body ? (
          <p className="text-ui-sm whitespace-pre-wrap text-muted-foreground">{body}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-muted-foreground">
          <span>
            <span className="text-foreground">{detail.author}</span> committed {ago(detail.date)}
          </span>
          <span className="flex items-center gap-1">
            commit <span className="font-mono text-foreground">{detail.sha.slice(0, 7)}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Copy the full SHA"
              onClick={() =>
                void navigator.clipboard.writeText(detail.sha).then(
                  () => toast.success('SHA copied'),
                  () => toast.error('Could not copy'),
                )
              }
            >
              <Copy />
            </Button>
          </span>
          {detail.parents.length > 0 ? (
            <span>
              {detail.parents.length === 1 ? 'parent' : 'parents'}{' '}
              <span className="font-mono">
                {detail.parents.map((parent) => parent.slice(0, 7)).join(' + ')}
              </span>
            </span>
          ) : null}
        </div>
      </header>
      <DiffList diff={detail.diff} truncated={detail.truncated} />
    </div>
  )
}

const STATE_BADGE: Record<
  'open' | 'draft' | 'merged' | 'closed',
  { readonly label: string; readonly icon: typeof GitPullRequest; readonly className: string }
> = {
  open: { label: 'Open', icon: GitPullRequest, className: 'bg-success text-success-foreground' },
  draft: { label: 'Draft', icon: GitPullRequestDraft, className: 'bg-muted text-foreground' },
  merged: { label: 'Merged', icon: GitMerge, className: 'bg-info text-info-foreground' },
  closed: {
    label: 'Closed',
    icon: GitPullRequestClosed,
    className: 'bg-destructive text-destructive-foreground',
  },
}

function badgeOf(pr: PullRequestDetail): keyof typeof STATE_BADGE {
  if (pr.state === 'MERGED') return 'merged'
  if (pr.state === 'CLOSED') return 'closed'
  return pr.draft ? 'draft' : 'open'
}

const MERGE_LABEL: Record<MergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Create a merge commit',
  rebase: 'Rebase and merge',
}

const MERGE_HINT: Record<MergeMethod, string> = {
  squash: 'The commits are combined into one commit on the base branch.',
  merge: 'All commits are added to the base branch with a merge commit.',
  rebase: 'The commits are replayed one by one onto the base branch.',
}

const CHECK_ICON: Record<PullRequestCheckState, ReactNode> = {
  success: <Check className="size-3.5 text-success" aria-label="Passed" />,
  failure: <X className="size-3.5 text-destructive" aria-label="Failed" />,
  pending: <CircleDot className="size-3.5 text-warning-foreground" aria-label="Pending" />,
  neutral: <CircleDot className="size-3.5 text-muted-foreground" aria-label="Skipped" />,
}

function MergeBox(props: {
  readonly repositoryId: string
  readonly pr: PullRequestDetail
}): ReactNode {
  const { pr } = props
  const merge = useMergePullRequest(props.repositoryId, pr.number)
  const [chosen, setChosen] = useState<MergeMethod | null>(null)
  const [confirming, setConfirming] = useState(false)
  const method = chosen !== null && pr.mergeMethods.includes(chosen) ? chosen : pr.mergeMethods[0]
  const conflict = pr.mergeable === 'CONFLICTING'
  const blocked = pr.mergeBlockedReason ?? (conflict ? 'Resolve the conflicts first.' : null)
  const notes = mergeNotes(pr)
  if (pr.state !== 'OPEN') {
    return (
      <div className="rounded-lg border border-border/70 p-4 text-ui-sm text-muted-foreground">
        {pr.state === 'MERGED' ? 'This pull request was merged.' : 'This pull request is closed.'}
      </div>
    )
  }
  return (
    <section
      aria-label="Merge"
      data-testid="pull-request-merge"
      className="flex flex-col gap-3 rounded-lg border border-border/70 p-4"
    >
      <ul className="flex flex-col gap-1.5">
        {notes.map((note) => (
          <li key={note.text} className="flex items-center gap-2 text-ui-sm">
            <span
              aria-hidden
              className={cn(
                'size-2 shrink-0 rounded-full',
                note.tone === 'ok' && 'bg-success',
                note.tone === 'warn' && 'bg-warning',
                note.tone === 'bad' && 'bg-destructive',
              )}
            />
            {note.text}
          </li>
        ))}
      </ul>
      {merge.isError ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {bridgeMessage(merge.error, 'GitHub refused the merge.')}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex">
          <Button
            type="button"
            size="sm"
            className="rounded-r-none"
            disabled={blocked !== null || method === undefined || merge.isPending}
            data-testid="pull-request-merge-button"
            onClick={() => setConfirming(true)}
          >
            <GitMerge />
            {merge.isPending ? 'Merging…' : method === undefined ? 'Merge' : MERGE_LABEL[method]}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                className="rounded-l-none border-l border-primary-foreground/20 px-2"
                disabled={blocked !== null || pr.mergeMethods.length < 2 || merge.isPending}
                aria-label="Choose how to merge"
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuRadioGroup
                value={method ?? ''}
                onValueChange={(value) => {
                  const next = pr.mergeMethods.find((candidate) => candidate === value)
                  if (next !== undefined) setChosen(next)
                }}
              >
                {pr.mergeMethods.map((candidate) => (
                  <DropdownMenuRadioItem key={candidate} value={candidate} className="items-start">
                    <span className="flex flex-col">
                      <span>{MERGE_LABEL[candidate]}</span>
                      <span className="text-ui-xs text-muted-foreground">
                        {MERGE_HINT[candidate]}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {blocked !== null ? (
          <span className="text-ui-xs text-muted-foreground">{blocked}</span>
        ) : null}
      </div>
      {method === undefined ? null : (
        <Dialog open={confirming} onOpenChange={setConfirming}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                Merge #{pr.number} into {pr.baseBranch}?
              </DialogTitle>
              <DialogDescription>
                {MERGE_HINT[method]} It merges as you, with your GitHub account, and only if no new
                commits were pushed since you loaded this pull request.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={merge.isPending}
                onClick={() =>
                  merge.mutate(
                    { method, headSha: pr.headSha },
                    {
                      onSuccess: () => toast.success(`Merged #${String(pr.number)}`),
                      onSettled: () => setConfirming(false),
                    },
                  )
                }
              >
                {MERGE_LABEL[method]}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}

type PullTab = 'conversation' | 'commits' | 'files'

export function PullRequestDetailPane(props: {
  readonly repositoryId: string
  readonly number: number
  readonly onOpenCommit: (sha: string) => void
  /** Extra lines about this pull request from Adamant itself, such as conflict repairs. */
  readonly note: string | null
}): ReactNode {
  const pull = usePullRequest(props.repositoryId, props.number)
  const [tab, setTab] = useState<PullTab>('conversation')
  if (pull.isPending) return <Loading />
  if (pull.isError) return <Failed error={pull.error} fallback="Could not load the pull request." />
  const pr = pull.data
  const badge = STATE_BADGE[badgeOf(pr)]
  const BadgeIcon = badge.icon
  const tabs: ReadonlyArray<{ id: PullTab; label: string; count: number | null }> = [
    { id: 'conversation', label: 'Conversation', count: null },
    { id: 'commits', label: 'Commits', count: pr.commits.length },
    { id: 'files', label: 'Files changed', count: pr.changedFiles },
  ]
  return (
    <div className="flex flex-col gap-4" data-testid="pull-request-detail">
      <header className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-ui-lg font-medium text-pretty">
            {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
          </h1>
          <SecondaryGitHubLink url={pr.url} />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-ui-xs font-medium',
              badge.className,
            )}
          >
            <BadgeIcon className="size-3.5" aria-hidden />
            {badge.label}
          </span>
          <span>
            <span className="text-foreground">{pr.author}</span>{' '}
            {pr.state === 'MERGED' ? 'merged' : 'wants to merge'} {pr.commits.length}{' '}
            {pr.commits.length === 1 ? 'commit' : 'commits'} into{' '}
            <span className="font-mono text-foreground">{pr.baseBranch}</span> from{' '}
            <span className="font-mono break-all text-foreground">{pr.headBranch}</span>
          </span>
          <span>
            <span className="text-success">+{pr.additions}</span>{' '}
            <span className="text-destructive">−{pr.deletions}</span>
          </span>
        </div>
      </header>
      <div
        role="tablist"
        aria-label="Pull request"
        className="flex gap-1 border-b border-border/70"
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              '-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
              tab === item.id
                ? 'border-foreground text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {item.label}
            {item.count === null ? null : (
              <span className="rounded-full bg-muted px-1.5 text-ui-xs tabular-nums">
                {item.count}
              </span>
            )}
          </button>
        ))}
      </div>
      {tab === 'conversation' ? (
        <div className="flex flex-col gap-4">
          <article className="rounded-lg border border-border/70">
            <header className="border-b border-border/60 bg-muted/30 px-4 py-2 text-ui-xs text-muted-foreground">
              <span className="text-foreground">{pr.author}</span> opened this {ago(pr.createdAt)}
            </header>
            <p className="px-4 py-3 text-ui-sm whitespace-pre-wrap">
              {pr.body.trim() || (
                <span className="text-muted-foreground">No description provided.</span>
              )}
            </p>
          </article>
          {props.note === null ? null : (
            <p className="text-ui-sm text-muted-foreground">{props.note}</p>
          )}
          {pr.checks.length > 0 ? (
            <section aria-label="Checks" className="rounded-lg border border-border/70">
              <h2 className="border-b border-border/60 px-4 py-2 text-ui-sm font-medium">Checks</h2>
              <ul className="flex flex-col divide-y divide-border/60">
                {pr.checks.map((check, index) => (
                  <li
                    key={`${check.name}:${String(index)}`}
                    className="flex items-center gap-2 px-4 py-1.5 text-ui-sm"
                  >
                    {CHECK_ICON[check.state]}
                    <span className="truncate">{check.name}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <MergeBox repositoryId={props.repositoryId} pr={pr} />
        </div>
      ) : tab === 'commits' ? (
        <CommitTimeline commits={pr.commits} order="oldest" onOpen={props.onOpenCommit} />
      ) : (
        <DiffList diff={pr.diff} truncated={pr.truncated} />
      )}
    </div>
  )
}
