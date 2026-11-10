import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { deriveStages, pullRequestOf } from '../../lib/stages'
import { formatDuration, isActiveStatus, needsAttention, relativeTime } from '../../services/api'
import { type DataSource } from '../../types/auth'
import { type RepositoryItem, type RunDetail } from '../../types/workbench'
import { CopyButton } from '../common/CopyButton'
import {
  ExternalLinkIcon,
  FileCodeIcon,
  GitBranchIcon,
  GitCommitIcon,
  HistoryIcon,
  PlayIcon,
  RotateCcwIcon,
  TerminalIcon,
} from '../ui/icons'
import { ChangesView } from './ChangesView'
import { FailureLog } from './FailureLog'
import { PipelineStepper } from './PipelineStepper'
import { RunTimeline } from './RunTimeline'
import { StatusBadge } from './StatusIcon'

type Tab = 'changes' | 'log' | 'timeline'

const NOT_IN_API =
  'The API has no route for this yet. Approve, request changes and abort need routes that write hitl_decisions.'

export interface RunDetailViewProps {
  detail: RunDetail
  repository: RepositoryItem | undefined
  source: DataSource
  onRefresh: () => void
  onRerun: () => void
}

export function RunDetailView({
  detail,
  repository,
  source,
  onRefresh,
  onRerun,
}: RunDetailViewProps) {
  const [tab, setTab] = useState<Tab>('changes')
  const { run, evidence, auditEvents } = detail
  const stages = useMemo(() => deriveStages(detail), [detail])
  const pr = pullRequestOf(detail)
  const active = isActiveStatus(run.status)
  const duration = Date.parse(run.updatedAt) - Date.parse(run.createdAt)

  // A running run's elapsed time ticks; a finished one shows how long it took.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])

  // Live runs have no patch or log in GET /runs/:id yet; say where they are instead.
  const missing =
    source === 'live'
      ? 'GET /runs/:id does not return the patch or logs yet. They are stored in patch_attempts and sandbox_results.'
      : 'This run has not produced one yet.'

  const changedFiles = (evidence?.candidatePatch?.match(/^\+\+\+ /gm) ?? []).length

  const tabs: { key: Tab; label: string; icon: ReactNode; count?: number }[] = [
    { key: 'changes', label: 'Changes', icon: <FileCodeIcon size={14} />, count: changedFiles },
    { key: 'log', label: 'Failure log', icon: <TerminalIcon size={14} /> },
    {
      key: 'timeline',
      label: 'Timeline',
      icon: <HistoryIcon size={14} />,
      count: auditEvents.length,
    },
  ]

  return (
    <section className="rd" aria-label={`Run ${run.id}`}>
      <header className="rd-head">
        <div className="rd-head-main">
          <div className="rd-title-row">
            <StatusBadge status={run.status} />
            <h1 className="rd-title">
              {repository ? (
                <>
                  <span className="text-muted">{repository.owner}/</span>
                  {repository.name}
                </>
              ) : (
                run.repositoryId
              )}
            </h1>
          </div>
          <dl className="rd-meta">
            <div>
              <dt className="sr-only">Commit</dt>
              <dd>
                <GitCommitIcon size={13} />
                <code>{run.sourceSha.slice(0, 10)}</code>
                <CopyButton value={run.sourceSha} label="commit SHA" />
              </dd>
            </div>
            <div>
              <dt className="sr-only">Bot branch</dt>
              <dd>
                <GitBranchIcon size={13} />
                <code>{run.targetBranch}</code>
              </dd>
            </div>
            <div>
              <dt className="sr-only">Started</dt>
              <dd title={run.createdAt}>Started {relativeTime(run.createdAt)}</dd>
            </div>
            <div>
              <dt className="sr-only">Duration</dt>
              <dd>
                {active ? 'Running for ' : 'Took '}
                {formatDuration(active ? now - Date.parse(run.createdAt) : duration)}
              </dd>
            </div>
            <div>
              <dt className="sr-only">Run id</dt>
              <dd>
                <code className="text-muted">{run.id}</code>
                <CopyButton value={run.id} label="run id" />
              </dd>
            </div>
          </dl>
        </div>

        <div className="rd-actions">
          <button
            type="button"
            className="btn-ghost btn-icon"
            onClick={onRefresh}
            title="Refresh"
            aria-label="Refresh run"
          >
            <RotateCcwIcon size={14} />
          </button>
          {!active && (
            <button
              type="button"
              className="btn-secondary"
              onClick={onRerun}
              title="Start a new run on the same commit"
            >
              <PlayIcon size={12} />
              Run again
            </button>
          )}
          {active && (
            <button type="button" className="btn-secondary" disabled title={NOT_IN_API}>
              Abort
            </button>
          )}
          {needsAttention(run.status) && (
            <>
              <button type="button" className="btn-secondary" disabled title={NOT_IN_API}>
                Request changes
              </button>
              <button type="button" className="btn-primary" disabled title={NOT_IN_API}>
                Approve and merge
              </button>
            </>
          )}
          {pr && (
            <a className="btn-primary" href={pr.url} target="_blank" rel="noreferrer">
              {pr.number ? `PR #${pr.number}` : 'Pull request'}
              <ExternalLinkIcon size={13} />
            </a>
          )}
        </div>
      </header>

      <PipelineStepper stages={stages} />

      <div className="tabs" role="tablist" aria-label="Run detail">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`panel-${t.key}`}
            className={`tab ${tab === t.key ? 'is-on' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.icon}
            {t.label}
            {t.count !== undefined && t.count > 0 && <span className="count-pill">{t.count}</span>}
          </button>
        ))}
      </div>

      <div className="rd-panel" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'changes' && (
          <ChangesView patch={evidence?.candidatePatch ?? ''} emptyMessage={missing} />
        )}
        {tab === 'log' && <FailureLog log={evidence?.baselineFailure} emptyMessage={missing} />}
        {tab === 'timeline' && <RunTimeline events={auditEvents} />}
      </div>
    </section>
  )
}
