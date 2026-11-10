import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDataClient } from '@/hooks/api/use-data-client'
import { mutationKeys, queryKeys } from '@/lib/query-keys'

/** Every run the account can see, newest first (GET /runs). */
export function useRunsQuery() {
  const client = useDataClient()
  return useQuery({
    queryKey: queryKeys.runs(client?.source ?? 'live'),
    queryFn: () => (client === null ? [] : client.listRuns()),
    enabled: client !== null,
  })
}

/** One run with its audit trail (GET /runs/:id). */
export function useRunQuery(runId: string | null) {
  const client = useDataClient()
  return useQuery({
    queryKey: queryKeys.run(client?.source ?? 'live', runId ?? ''),
    queryFn: () => {
      if (client === null || runId === null) throw new Error('No run selected')
      return client.getRun(runId)
    },
    enabled: client !== null && runId !== null,
  })
}

export function useRepositoriesQuery() {
  const client = useDataClient()
  return useQuery({
    queryKey: queryKeys.repositories(client?.source ?? 'live'),
    queryFn: () => (client === null ? [] : client.listRepositories()),
    enabled: client !== null,
    staleTime: 60_000,
  })
}

export function useRunCreateMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.createRun(),
    mutationFn: (params: { repositoryId: string; sourceSha: string }) => {
      if (client === null) throw new Error('Sign in to start a repair.')
      return client.createRun(params)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['runs'] }),
  })
}
