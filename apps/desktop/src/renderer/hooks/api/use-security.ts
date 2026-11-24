import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type DesktopSecurityFinding } from '@adamant/desktop-contract'

export function useRepositoryVulnerabilities(repositoryId: string | undefined) {
  return useQuery<DesktopSecurityFinding[]>({
    queryKey: ['repositories', repositoryId, 'vulnerabilities'],
    queryFn: () =>
      repositoryId
        ? window.adamant.getRepositoryVulnerabilities(repositoryId)
        : Promise.resolve([]),
    enabled: Boolean(repositoryId),
    // A heal in flight changes the finding's status, and a repository nobody has scanned yet is
    // filled by a scan the server queued on this read: poll for both instead of showing stale rows.
    refetchInterval: (query) => {
      const rows = query.state.data
      if (!rows) return false
      if (rows.length === 0) return 15_000
      return rows.some((f) => f.status === 'fixing') ? 5_000 : false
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
