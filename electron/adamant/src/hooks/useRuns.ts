import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type DataClient, computeMetrics, isActiveStatus } from '../services/api'
import { type RunSummary, type RunDetail, type RepositoryItem } from '../types/workbench'

const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback)

/** While a run is moving, live data is re-read this often. */
const LIVE_REFRESH_MS = 5_000

export function useRuns(client: DataClient) {
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [repositories, setRepositories] = useState<RepositoryItem[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [selectedRun, setSelectedRun] = useState<RunDetail | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [lastUpdated, setLastUpdated] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Clicking runs quickly fires overlapping detail requests; only the latest may land.
  const latestDetailRequest = useRef(0)

  const loadDetail = useCallback(
    async (id: string) => {
      const request = ++latestDetailRequest.current
      try {
        const detail = await client.getRun(id)
        if (request === latestDetailRequest.current) setSelectedRun(detail)
      } catch (err) {
        if (request === latestDetailRequest.current) {
          setSelectedRun(null)
          setError(message(err, 'Failed to load run detail'))
        }
      }
    },
    [client],
  )

  const refresh = useCallback(async () => {
    // Repositories can fail on their own (no GitHub App yet) without hiding runs.
    const [runsResult, reposResult] = await Promise.allSettled([
      client.listRuns(),
      client.listRepositories(),
    ])
    setIsLoading(false)
    if (reposResult.status === 'fulfilled') setRepositories(reposResult.value)
    if (runsResult.status === 'rejected') {
      setError(message(runsResult.reason, 'Failed to load runs'))
      return null
    }
    setRuns(runsResult.value)
    setLastUpdated(new Date().toISOString())
    setError(
      reposResult.status === 'rejected'
        ? `Repositories: ${message(reposResult.reason, 'could not be loaded')}`
        : null,
    )
    return runsResult.value
  }, [client])

  useEffect(() => {
    // Async so no state is set synchronously inside the effect body.
    void (async () => {
      const fetched = await refresh()
      const first = fetched?.[0]
      if (first) {
        setSelectedRunId((current) => current ?? first.id)
        await loadDetail(first.id)
      }
    })()
  }, [refresh, loadDetail])

  const selectRun = useCallback(
    async (id: string) => {
      setSelectedRunId(id)
      // Drop the previous run at once so its diff never shows under the new id.
      setSelectedRun((current) => (current?.run.id === id ? current : null))
      await loadDetail(id)
    },
    [loadDetail],
  )

  const refreshAll = useCallback(async () => {
    await refresh()
    if (selectedRunId) await loadDetail(selectedRunId)
  }, [refresh, loadDetail, selectedRunId])

  const hasActive = runs.some((r) => isActiveStatus(r.status))
  useEffect(() => {
    if (client.source !== 'live' || !hasActive) return
    const timer = setInterval(() => void refreshAll(), LIVE_REFRESH_MS)
    return () => clearInterval(timer)
  }, [client.source, hasActive, refreshAll])

  /** Resolves to the new run's id, or null when the request was refused. */
  const triggerRun = useCallback(
    async (repositoryId: string, sourceSha: string): Promise<string | null> => {
      try {
        const newRun = await client.createRun({ repositoryId, sourceSha })
        await refresh()
        await selectRun(newRun.id)
        return newRun.id
      } catch (err) {
        setError(message(err, 'Failed to start the run'))
        return null
      }
    },
    [client, refresh, selectRun],
  )

  const metrics = useMemo(() => computeMetrics(runs), [runs])

  return {
    runs,
    repositories,
    metrics,
    selectedRunId,
    selectedRun,
    isLoading,
    lastUpdated,
    error,
    clearError: () => setError(null),
    refresh: refreshAll,
    selectRun,
    triggerRun,
  }
}
