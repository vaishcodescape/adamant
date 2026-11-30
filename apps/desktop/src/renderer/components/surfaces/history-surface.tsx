import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { History, WifiOff } from 'lucide-react'
import { type RunListQuery, type RunStatus } from '@adamant/desktop-contract'
import { useOnlineStatus } from '@/hooks/api/use-activity'
import { useRepositoriesQuery, useRunsPageQuery } from '@/hooks/api/use-runs'
import { HealKindBadge, HealStatusBadge } from '@/components/heals/heal-status-badge'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  historyTimeBounds,
  isStatusInHistoryScope,
  resolveHistoryStatusQuery,
  type HistoryScope,
} from '@/lib/heals/supervision'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { useCompactRelativeTime } from '@/lib/relative-time'

type TimePreset = 'all' | '24h' | '7d' | '30d'

const PAGE_SIZE = 25

const SCOPES: ReadonlyArray<{ readonly value: HistoryScope; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'tasks', label: 'Tasks' },
  { value: 'messages', label: 'Messages' },
]

const EMPTY_TEXT: Readonly<Record<HistoryScope, string>> = {
  all: 'No runs matched your filters.',
  tasks: 'No heals are in progress or finished.',
  messages: 'No heal is waiting on you.',
}

/**
 * Searchable, filterable, paginated supervision table for heals (`US-10`).
 * Backed by server-side `GET /runs` query filters & pagination with offline recovery.
 */
export function HistorySurface(): ReactNode {
  const online = useOnlineStatus()
  const navigate = useNavigate()
  const reposQuery = useRepositoriesQuery()
  const repositories = reposQuery.data ?? []

  const [scope, setScope] = useState<HistoryScope>('all')
  const [searchText, setSearchText] = useState('')
  const [statusFilter, setStatusFilter] = useState<RunStatus | 'all'>('all')
  const [repoFilter, setRepoFilter] = useState<string>('all')
  const [timePreset, setTimePreset] = useState<TimePreset>('all')
  const [offset, setOffset] = useState(0)

  const trimmedSearch = searchText.trim()
  // Computed once per preset: a fresh Date.now() each render changed the query key every render,
  // so the page refetched without end.
  const timeBounds = useMemo(() => historyTimeBounds(timePreset), [timePreset])
  const { availableStatuses, effectiveStatusFilter, queryStatuses } = resolveHistoryStatusQuery(
    scope,
    statusFilter,
  )
  const query: RunListQuery = {
    ...(queryStatuses !== undefined ? { status: queryStatuses } : {}),
    ...(repoFilter !== 'all' ? { repositoryId: repoFilter } : {}),
    ...(trimmedSearch.length > 0 ? { q: trimmedSearch } : {}),
    ...timeBounds,
    limit: PAGE_SIZE,
    offset,
  }

  const runsQuery = useRunsPageQuery(query)
  const page = runsQuery.data
  const visible = page?.runs ?? []
  const total = page?.total ?? visible.length
  const hasMore = page?.hasMore ?? false

  const repoById = new Map(repositories.map((repo) => [repo.id, `${repo.owner}/${repo.name}`]))

  return (
    <div
      data-testid="history-surface"
      className="flex h-full min-h-0 w-full flex-1 flex-col bg-canvas text-canvas-foreground"
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-4">
        <History className="size-4 text-muted-foreground" aria-hidden />
        <h1 className="text-ui-sm font-medium">All heals</h1>
        <span className="text-ui-xs text-muted-foreground tabular-nums">{total}</span>
      </header>

      {!online ? (
        <div
          role="status"
          data-testid="history-offline-banner"
          className="mx-4 mt-2 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-1.5 text-ui-xs text-warning-foreground"
        >
          <WifiOff className="size-3.5 shrink-0" aria-hidden />
          <span>Offline: showing last loaded runs. Reconnects and refreshes automatically.</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-4 py-2">
        <Input
          type="search"
          value={searchText}
          onChange={(event) => {
            setSearchText(event.target.value)
            setOffset(0)
          }}
          placeholder="Search run ID, commit SHA, or branch..."
          aria-label="Search runs"
          className="h-8 w-64 text-ui-xs"
        />
        <select
          aria-label="Filter by status"
          value={effectiveStatusFilter}
          onChange={(event) => {
            setStatusFilter(event.target.value as RunStatus | 'all')
            setOffset(0)
          }}
          className="h-8 rounded-md border border-input bg-background px-2 text-ui-xs text-foreground"
        >
          <option value="all">All statuses</option>
          {availableStatuses.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by repository"
          value={repoFilter}
          onChange={(event) => {
            setRepoFilter(event.target.value)
            setOffset(0)
          }}
          className="h-8 rounded-md border border-input bg-background px-2 text-ui-xs text-foreground"
        >
          <option value="all">All repositories</option>
          {repositories.map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.owner}/{repo.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by time range"
          value={timePreset}
          onChange={(event) => {
            setTimePreset(event.target.value as TimePreset)
            setOffset(0)
          }}
          className="h-8 rounded-md border border-input bg-background px-2 text-ui-xs text-foreground"
        >
          <option value="all">All time</option>
          <option value="24h">Last 24 hours</option>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
        </select>
      </div>

      <Tabs
        value={scope}
        onValueChange={(value) => {
          const next = SCOPES.find((entry) => entry.value === value)
          if (next !== undefined) {
            setScope(next.value)
            if (statusFilter !== 'all' && !isStatusInHistoryScope(statusFilter, next.value)) {
              setStatusFilter('all')
            }
            setOffset(0)
          }
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="shrink-0 px-4 py-2">
          <TabsList
            variant="scope"
            size="scope"
            aria-label="History scope"
            indicatorIndex={SCOPES.findIndex((entry) => entry.value === scope)}
          >
            {SCOPES.map((entry) => (
              <TabsTrigger key={entry.value} value={entry.value} variant="scope">
                {entry.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value={scope} className="min-h-0 overflow-y-auto p-2">
          {runsQuery.isPending ? (
            <div className="flex h-24 items-center justify-center">
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
            </div>
          ) : null}
          {runsQuery.isError ? (
            <p className="px-2 py-6 text-center text-ui-sm text-destructive">
              {runsQuery.error.message}
            </p>
          ) : null}
          {runsQuery.isSuccess && visible.length === 0 ? (
            <p className="px-2 py-10 text-center text-ui-sm text-muted-foreground">
              {EMPTY_TEXT[scope]}
            </p>
          ) : null}
          <ul className="flex flex-col gap-0.5">
            {visible.map((run) => {
              const repoLabel = repoById.get(run.repositoryId) ?? run.repositoryId.slice(0, 8)
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    onClick={() => navigateToTabIntent(navigate, healTabIntent(run.id), undefined)}
                    className="flex min-h-10 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 active:press-scrim"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground">{repoLabel}</span>
                        <span className="font-mono text-ui-xs text-muted-foreground">
                          {run.id.slice(0, 8)} · {run.sourceSha.slice(0, 7)}
                        </span>
                      </div>
                      <p className="truncate text-ui-xs text-muted-foreground">
                        {run.escalationReason
                          ? `Escalated: ${run.escalationReason}`
                          : run.failureReason
                            ? `Failure: ${run.failureReason}`
                            : run.cancellationReason
                              ? `Cancelled: ${run.cancellationReason}`
                              : run.targetBranch}
                      </p>
                    </div>
                    {(run.recoveryCount ?? 0) > 0 ? (
                      <Badge variant="warning" size="xs">
                        Recovered {run.recoveryCount}x
                      </Badge>
                    ) : null}
                    {run.hasUntestedCandidate ? (
                      <Badge variant="warning" size="xs">
                        Untested
                      </Badge>
                    ) : null}
                    {run.attempts !== undefined && run.attempts > 0 ? (
                      <Badge variant="muted" size="xs">
                        {run.attempts} attempt{run.attempts === 1 ? '' : 's'}
                      </Badge>
                    ) : null}
                    <HealKindBadge kind={run.kind} className={undefined} />
                    <HealStatusBadge status={run.status} className={undefined} />
                    <HealAge createdAt={run.createdAt} />
                  </button>
                </li>
              )
            })}
          </ul>
          {total > PAGE_SIZE || offset > 0 ? (
            <div className="mt-3 flex items-center justify-between border-t border-border/40 px-2 pt-2 text-ui-xs text-muted-foreground">
              <span>
                Showing {visible.length === 0 ? 0 : offset + 1}–{offset + visible.length} of {total}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!hasMore}
                  onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  )
}

/** A reserved-width timestamp, so the badges beside it line up down the list. */
function HealAge(props: { readonly createdAt: string }): ReactNode {
  const age = useCompactRelativeTime(Date.parse(props.createdAt))
  return (
    <span className="w-16 shrink-0 text-right text-ui-xs text-muted-foreground tabular-nums">
      {age}
    </span>
  )
}
