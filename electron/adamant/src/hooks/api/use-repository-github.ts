import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type MergeMethod } from '@adamant/shared'
import { useDataSource } from '@/hooks/api/use-auth-status'
import { invalidateListsAndFolders } from '@/hooks/api/use-workspaces'
import { desktopBridge } from '@/lib/api/data-client'

function bridgeOrThrow() {
  const bridge = desktopBridge()
  if (!bridge) throw new Error('Open the desktop app to read GitHub.')
  return bridge
}

/** A commit with its diff. A commit never changes, so it is read once per session. */
export function useRepositoryCommit(repositoryId: string, sha: string | null) {
  const source = useDataSource()
  return useQuery({
    queryKey: ['repository-commit', source, repositoryId, sha],
    queryFn: () => {
      if (sha === null) throw new Error('Choose a commit.')
      return bridgeOrThrow().getRepositoryCommit(repositoryId, sha)
    },
    enabled: source === 'live' && sha !== null,
    staleTime: Infinity,
    retry: false,
  })
}

export function usePullRequest(repositoryId: string, number: number | null) {
  const source = useDataSource()
  return useQuery({
    queryKey: ['repository-pull-request', source, repositoryId, number],
    queryFn: () => {
      if (number === null) throw new Error('Choose a pull request.')
      return bridgeOrThrow().getPullRequest(repositoryId, number)
    },
    enabled: source === 'live' && number !== null,
    staleTime: 30_000,
    retry: false,
  })
}

export function useMergePullRequest(repositoryId: string, number: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { readonly method: MergeMethod; readonly headSha: string }) =>
      bridgeOrThrow().mergePullRequest(repositoryId, number, input.method, input.headSha),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['repository-pull-request'] }),
        queryClient.invalidateQueries({ queryKey: ['repository-activity'] }),
      ])
    },
  })
}

/** Opens the repository's folder on this computer, cloning it first when there is none. */
export function useOpenRepositoryFolder(repositoryId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => bridgeOrThrow().openRepositoryFolder(repositoryId),
    onSuccess: (folder) => {
      if (folder !== null) void invalidateListsAndFolders(queryClient)
    },
  })
}
