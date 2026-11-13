import { type CreateRunRequest } from '@adamant/desktop-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDataClient } from '@/hooks/api/use-data-client'
import { mutationKeys, queryKeys } from '@/lib/query-keys'

/** Every run the account can see, newest first (GET /runs). */
export function useRunsQuery() {
  const client = useDataClient()
  return useQuery({
    queryKey: queryKeys.runs(),
    queryFn: () => (client === null ? [] : client.listRuns()),
    enabled: client !== null,
  })
}

/** One run with its audit trail (GET /runs/:id). */
export function useRunQuery(runId: string | null) {
  const client = useDataClient()
  return useQuery({
    queryKey: queryKeys.run(runId ?? ''),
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
    queryKey: queryKeys.repositories(),
    queryFn: () => (client === null ? [] : client.listRepositories()),
    enabled: client !== null,
    staleTime: 60_000,
  })
}

/** Stops a queued or running heal from the app. */
export function useRunStopMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (runId: string) => {
      if (client === null) throw new Error('Sign in to stop a heal.')
      return client.stopRun(runId)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['runs'] }),
  })
}

/** Resumes a stopped or failed heal from the app, as the same run. */
export function useRunResumeMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (runId: string) => {
      if (client === null) throw new Error('Sign in to resume a heal.')
      return client.resumeRun(runId)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['runs'] }),
  })
}

export function useRunCreateMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.createRun(),
    mutationFn: (params: CreateRunRequest) => {
      if (client === null) throw new Error('Sign in to start a repair.')
      return client.createRun(params)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['runs'] }),
  })
}
