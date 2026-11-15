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
