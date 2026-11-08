import { type DataSource } from '../types/auth'
import { type RunSummary, type RunDetail, type RepositoryItem } from '../types/workbench'
import { RunList } from '../components/runs/RunList'
import { RunDetailView } from '../components/runs/RunDetailView'
import { GitPullRequestIcon, LoaderIcon } from '../components/ui/icons'

export interface RunsDiffsPageProps {
  runs: RunSummary[]
  repositories: RepositoryItem[]
  selectedRunId: string | null
  selectedRun: RunDetail | null
  isLoading: boolean
  lastUpdated: string | null
  source: DataSource
  onSelectRun: (id: string) => void
  onRefresh: () => void
  onRerun: (repositoryId: string, sourceSha: string) => void
}

export function RunsDiffsPage({
  runs,
  repositories,
  selectedRunId,
  selectedRun,
  isLoading,
  lastUpdated,
  source,
  onSelectRun,
  onRefresh,
  onRerun,
}: RunsDiffsPageProps) {
  // Only show the detail that belongs to the highlighted run; while the next
  // one loads, a spinner beats the previous run's diff under the new id.
  const detail = selectedRun && selectedRun.run.id === selectedRunId ? selectedRun : null

  return (
    <div className="runs-page">
      <RunList
        runs={runs}
        repositories={repositories}
        selectedRunId={selectedRunId}
        isLoading={isLoading}
        lastUpdated={lastUpdated}
        onSelect={onSelectRun}
        onRefresh={onRefresh}
      />

      {detail ? (
        <RunDetailView
          key={detail.run.id}
          detail={detail}
          repository={repositories.find((r) => r.id === detail.run.repositoryId)}
          source={source}
          onRefresh={onRefresh}
          onRerun={() => onRerun(detail.run.repositoryId, detail.run.sourceSha)}
        />
      ) : (
        <div className="empty-state is-page">
          {selectedRunId ? (
            <>
              <LoaderIcon size={22} className="spin" />
              <p>Loading run</p>
            </>
          ) : (
            <>
              <GitPullRequestIcon size={24} />
              <p>Select a run</p>
              <span>Its patch, failure log and timeline open here. Use ↑ and ↓ to move.</span>
            </>
          )}
        </div>
      )}
    </div>
  )
}
