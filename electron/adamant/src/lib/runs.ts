import { isActiveStatus, isFinished, needsAttention } from '../services/api'
import { type RepositoryItem, type RunStatus, type RunSummary } from '../types/workbench'

export type RunFilter = 'all' | 'active' | 'attention' | 'finished'

export const RUN_FILTERS: { value: RunFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'attention', label: 'Needs you' },
  { value: 'finished', label: 'Finished' },
]

export function matchesFilter(run: RunSummary, filter: RunFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'active') return isActiveStatus(run.status)
  if (filter === 'attention') return needsAttention(run.status)
  return isFinished(run.status)
}

/** List groups, in the order a person should look at them. */
export function groupRuns(runs: readonly RunSummary[]) {
  return [
    {
      key: 'attention',
      title: 'Needs your review',
      runs: runs.filter((r) => needsAttention(r.status)),
    },
    { key: 'active', title: 'In progress', runs: runs.filter((r) => isActiveStatus(r.status)) },
    { key: 'finished', title: 'Finished', runs: runs.filter((r) => isFinished(r.status)) },
  ].filter((g) => g.runs.length > 0)
}

export function repositoryLabel(repositories: readonly RepositoryItem[], id: string): string {
  const repo = repositories.find((r) => r.id === id)
  return repo ? `${repo.owner}/${repo.name}` : id
}

export type Tone = 'ok' | 'bad' | 'live' | 'warn' | 'idle'

export function statusTone(status: RunStatus): Tone {
  switch (status) {
    case 'succeeded':
      return 'ok'
    case 'failed':
      return 'bad'
    case 'running':
    case 'publishing':
      return 'live'
    case 'awaiting_hitl':
    case 'changes_requested':
      return 'warn'
    default:
      return 'idle'
  }
}
