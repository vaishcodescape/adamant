import { useRef, useState, type KeyboardEvent } from 'react'
import { relativeTime, STATUS_LABEL } from '../../services/api'
import { groupRuns, matchesFilter, RUN_FILTERS, type RunFilter } from '../../lib/runs'
import { type RepositoryItem, type RunSummary } from '../../types/workbench'
import { InboxIcon, RotateCcwIcon, SearchIcon } from '../ui/icons'
import { StatusIcon } from './StatusIcon'

export interface RunListProps {
  runs: RunSummary[]
  repositories: RepositoryItem[]
  selectedRunId: string | null
  isLoading: boolean
  lastUpdated: string | null
  onSelect: (id: string) => void
  onRefresh: () => void
}

function repoName(repositories: RepositoryItem[], id: string) {
  const repo = repositories.find((r) => r.id === id)
  return repo ? { owner: repo.owner, name: repo.name } : { owner: '', name: id }
}

export function RunList({
  runs,
  repositories,
  selectedRunId,
  isLoading,
  lastUpdated,
  onSelect,
  onRefresh,
}: RunListProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<RunFilter>('all')
  const listRef = useRef<HTMLDivElement>(null)

  const q = query.trim().toLowerCase()
  const visible = runs.filter((r) => {
    if (!matchesFilter(r, filter)) return false
    if (!q) return true
    const { owner, name } = repoName(repositories, r.repositoryId)
    return [r.id, r.sourceSha, r.targetBranch, owner, name, STATUS_LABEL[r.status]].some((v) =>
      v.toLowerCase().includes(q),
    )
  })
  const groups = groupRuns(visible)
  const ordered = groups.flatMap((g) => g.runs)
  const counts = Object.fromEntries(
    RUN_FILTERS.map((f) => [f.value, runs.filter((r) => matchesFilter(r, f.value)).length]),
  ) as Record<RunFilter, number>

  // Arrow keys move through the list like a native listbox.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const index = ordered.findIndex((r) => r.id === selectedRunId)
    const next = ordered[e.key === 'ArrowDown' ? index + 1 : Math.max(index - 1, 0)]
    if (!next) return
    onSelect(next.id)
    listRef.current
      ?.querySelector<HTMLElement>(`[data-run="${next.id}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <aside className="rl" aria-label="Runs">
      <div className="rl-head">
        <div className="rl-title-row">
          <h2 className="rl-title">Runs</h2>
          <span className="count-pill">{runs.length}</span>
          <button
            type="button"
            className="btn-ghost btn-icon ml-auto"
            onClick={onRefresh}
            title={lastUpdated ? `Refresh · updated ${relativeTime(lastUpdated)}` : 'Refresh'}
            aria-label="Refresh runs"
          >
            <RotateCcwIcon size={14} />
          </button>
        </div>

        <label className="search-field">
          <SearchIcon size={14} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search repo, run, SHA"
            aria-label="Search runs"
          />
        </label>

        <div className="segmented" role="group" aria-label="Filter runs">
          {RUN_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              className={filter === f.value ? 'is-on' : ''}
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
            >
              {f.label}
              {f.value !== 'all' && counts[f.value] > 0 && (
                <span className="segmented-count">{counts[f.value]}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div
        className="rl-body"
        ref={listRef}
        role="listbox"
        aria-label="Runs"
        aria-activedescendant={selectedRunId ? `run-${selectedRunId}` : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {isLoading &&
          [0, 1, 2].map((i) => (
            <div key={i} className="rl-skeleton" aria-hidden="true">
              <span />
              <span />
            </div>
          ))}

        {!isLoading && ordered.length === 0 && (
          <div className="empty-state">
            <InboxIcon size={22} />
            <p>{runs.length === 0 ? 'No runs yet' : 'Nothing matches'}</p>
            <span>
              {runs.length === 0
                ? 'A run starts when CI fails on a connected repository, or from Start a repair.'
                : 'Try another filter or search.'}
            </span>
          </div>
        )}

        {groups.map((group) => (
          <section key={group.key} className="rl-group" aria-label={group.title}>
            <h3 className="rl-group-title">
              {group.title}
              <span>{group.runs.length}</span>
            </h3>
            {group.runs.map((run) => {
              const { owner, name } = repoName(repositories, run.repositoryId)
              const selected = run.id === selectedRunId
              return (
                <button
                  key={run.id}
                  id={`run-${run.id}`}
                  data-run={run.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  className={`rl-item ${selected ? 'is-selected' : ''}`}
                  onClick={() => onSelect(run.id)}
                >
                  <StatusIcon status={run.status} />
                  <span className="rl-item-main">
                    <span className="rl-item-line">
                      <span className="rl-repo">
                        {owner && <span className="rl-owner">{owner}/</span>}
                        {name}
                      </span>
                      <time className="rl-time" dateTime={run.createdAt} title={run.createdAt}>
                        {relativeTime(run.createdAt)}
                      </time>
                    </span>
                    <span className="rl-item-line rl-meta">
                      <span>{STATUS_LABEL[run.status]}</span>
                      <code>{run.sourceSha.slice(0, 7)}</code>
                    </span>
                  </span>
                </button>
              )
            })}
          </section>
        ))}
      </div>
    </aside>
  )
}
