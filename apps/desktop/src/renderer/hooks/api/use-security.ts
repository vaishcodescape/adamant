import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type RepositoryVulnerabilities } from '@adamant/desktop-contract'

const EMPTY: RepositoryVulnerabilities = { findings: [], scan: null }

export function useRepositoryVulnerabilities(repositoryId: string | undefined) {
  return useQuery<RepositoryVulnerabilities>({
    queryKey: ['repositories', repositoryId, 'vulnerabilities'],
    queryFn: () =>
      repositoryId
        ? window.adamant.getRepositoryVulnerabilities(repositoryId)
        : Promise.resolve(EMPTY),
    enabled: Boolean(repositoryId),
    // Poll only while a scan is queued or running. A finished empty scan stays put.
    refetchInterval: (query) => {
      const report = query.state.data
      if (!report) return false
      const status = report.scan?.status
      if (status === 'queued' || status === 'running') return 2_000
      return report.findings.some((finding) => finding.status === 'fixing') ? 5_000 : false
    },
  })
}

export function useFixVulnerability(repositoryId: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation<{ runId: string; status: string }, Error, string>({
    mutationFn: (findingId: string) => {
      if (!repositoryId) throw new Error('Repository ID is required')
      return window.adamant.fixRepositoryVulnerability(repositoryId, findingId)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['repositories', repositoryId, 'vulnerabilities'],
      })
      void queryClient.invalidateQueries({ queryKey: ['runs'] })
    },
  })
}

/** Asks for a fresh scan of the repository; the list polls until it finishes. */
export function useScanVulnerabilities(repositoryId: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation<void, Error, void>({
    mutationFn: () => {
      if (!repositoryId) throw new Error('Repository ID is required')
      return window.adamant.scanRepositoryVulnerabilities(repositoryId)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['repositories', repositoryId, 'vulnerabilities'],
      })
    },
  })
}
