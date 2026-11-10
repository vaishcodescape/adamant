import { useEffect, useRef, useState } from 'react'
import { type RunSummary, type RepositoryItem, type SystemMetrics } from '../types/workbench'
import { COMMIT_SHA, needsAttention, relativeTime, STATUS_LABEL } from '../services/api'
import { repositoryLabel } from '../lib/runs'
import { StatusIcon } from '../components/runs/StatusIcon'
import { ChevronRightIcon, PlayIcon, InboxIcon, CheckCircleIcon } from '../components/ui/icons'

export interface DashboardPageProps {
  runs: RunSummary[]
  repositories: RepositoryItem[]
  metrics: SystemMetrics
  isLoading: boolean
  /** Changes whenever something asks for the SHA field to take focus. */
  focusTriggerRequest: number
  onSelectRun: (id: string) => void
  onViewAllRuns: () => void
  /** Resolves true when the run was started. */
  onTriggerRun: (repoId: string, sourceSha: string) => Promise<boolean>
}

export function DashboardPage({
  runs,
  repositories,
  metrics,
  isLoading,
  focusTriggerRequest,
  onSelectRun,
  onViewAllRuns,
  onTriggerRun,
}: DashboardPageProps) {
  const [chosenRepo, setChosenRepo] = useState<string | null>(null)
  const [sourceSha, setSourceSha] = useState('')
  const [shaError, setShaError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const shaInput = useRef<HTMLInputElement>(null)

  // Repositories arrive after the first render, so the default follows them
  // instead of being frozen to whatever existed when the page mounted.
  const selectedRepo =
    chosenRepo && repositories.some((r) => r.id === chosenRepo)
      ? chosenRepo
      : (repositories[0]?.id ?? '')

  useEffect(() => {
    if (focusTriggerRequest > 0) shaInput.current?.focus()
  }, [focusTriggerRequest])

  const attention = runs.filter((r) => needsAttention(r.status))
  const recent = runs.slice(0, 8)

  const submit = async () => {
    const sha = sourceSha.trim()
    if (!COMMIT_SHA.test(sha)) {
      setShaError('Paste the full 40-character SHA of the commit whose CI failed.')
      shaInput.current?.focus()
      return
    }
    setShaError(null)
    setIsSubmitting(true)
    try {
      if (await onTriggerRun(selectedRepo, sha)) setSourceSha('')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="page-sub">
            {isLoading
              ? 'Loading runs…'
              : attention.length > 0
                ? `${attention.length} ${attention.length === 1 ? 'run needs' : 'runs need'} your review.`
                : 'Nothing is waiting on you.'}
          </p>
        </div>
      </header>

      <dl className="stats">
        <div className="stat">
          <dt>Runs</dt>
          <dd>{metrics.totalRuns}</dd>
        </div>
        <div className="stat">
          <dt>Success rate</dt>
          <dd>{metrics.successRate}</dd>
          <small>succeeded ÷ finished</small>
        </div>
        <div className="stat">
          <dt>Running now</dt>
          <dd>{metrics.activeSandboxes}</dd>
        </div>
        <div className="stat">
          <dt>Median time to fix</dt>
          <dd>{metrics.medianDuration}</dd>
          <small>start → finish</small>
        </div>
      </dl>

      <div className="overview-grid">
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <h2 className="panel-title">Start a repair</h2>
          <p className="panel-sub">
            Adamant reproduces the failing test on that commit, writes a fix, proves it in a sandbox
            and opens a pull request.
          </p>

          <label className="field">
            <span>Repository</span>
            <select
              value={selectedRepo}
              onChange={(e) => setChosenRepo(e.target.value)}
              disabled={repositories.length === 0}
            >
              {repositories.length === 0 && <option value="">No repositories connected</option>}
              {repositories.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.owner}/{r.name}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Commit SHA</span>
            <input
              ref={shaInput}
              type="text"
              value={sourceSha}
              onChange={(e) => {
                setSourceSha(e.target.value)
                if (shaError) setShaError(null)
              }}
              placeholder="e.g. ef0a50e82c1bf439a012de94821a001122334455"
              className="mono"
              aria-invalid={shaError !== null}
              aria-describedby={shaError ? 'sha-error' : undefined}
              spellCheck={false}
              autoComplete="off"
            />
            {shaError && (
              <small id="sha-error" className="field-error" role="alert">
                {shaError}
              </small>
            )}
          </label>

          <button type="submit" className="btn-primary" disabled={isSubmitting || !selectedRepo}>
            <PlayIcon size={12} />
            {isSubmitting ? 'Starting…' : 'Start repair'}
          </button>
        </form>

        <section className="panel">
          <h2 className="panel-title">Needs your review</h2>
          {attention.length === 0 ? (
            <div className="empty-state">
              <CheckCircleIcon size={20} />
              <p>All clear</p>
              <span>Runs that wait for your approval show up here.</span>
            </div>
          ) : (
            <ul className="mini-list">
              {attention.map((run) => (
                <li key={run.id}>
                  <button type="button" className="mini-row" onClick={() => onSelectRun(run.id)}>
                    <StatusIcon status={run.status} />
                    <span className="truncate">
                      {repositoryLabel(repositories, run.repositoryId)}
                    </span>
                    <span className="text-muted">{STATUS_LABEL[run.status]}</span>
                    <ChevronRightIcon size={14} className="ml-auto" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel is-flush">
        <div className="panel-bar">
          <h2 className="panel-title">Recent runs</h2>
          <button type="button" className="btn-link ml-auto" onClick={onViewAllRuns}>
            View all runs
          </button>
        </div>
        {recent.length === 0 ? (
          <div className="empty-state">
            <InboxIcon size={20} />
            <p>{isLoading ? 'Loading…' : 'No runs yet'}</p>
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Repository</th>
                <th>Status</th>
                <th>Commit</th>
                <th>Started</th>
                <th>
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {recent.map((run) => (
                <tr
                  key={run.id}
                  onClick={() => onSelectRun(run.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelectRun(run.id)
                    }
                  }}
                  tabIndex={0}
                  className="is-clickable"
                  aria-label={`Open run ${run.id}`}
                >
                  <td className="strong">{repositoryLabel(repositories, run.repositoryId)}</td>
                  <td>
                    <span className="inline-status">
                      <StatusIcon status={run.status} size={14} />
                      {STATUS_LABEL[run.status]}
                    </span>
                  </td>
                  <td>
                    <code>{run.sourceSha.slice(0, 7)}</code>
                  </td>
                  <td className="text-muted" title={run.createdAt}>
                    {relativeTime(run.createdAt)}
                  </td>
                  <td className="cell-end">
                    <ChevronRightIcon size={14} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}
