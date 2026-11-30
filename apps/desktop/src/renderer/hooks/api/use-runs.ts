import {
  type CreateRunRequest,
  type EscalateRunRequest,
  type HitlDecisionRequest,
  type RunControlRequest,
  type RunListPage,
  type RunListQuery,
} from '@adamant/desktop-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDataClient } from '@/hooks/api/use-data-client'
import { mutationKeys, queryKeys } from '@/lib/query-keys'

export type RunControlTarget = string | ({ runId: string } & RunControlRequest)

function splitControlTarget(target: RunControlTarget): {
  runId: string
  options?: RunControlRequest
} {
  if (typeof target === 'string') return { runId: target }
  const { runId, expectedVersion, reason } = target
  return {
    runId,
    ...(expectedVersion !== undefined || reason !== undefined
      ? {
          options: {
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            ...(reason !== undefined ? { reason } : {}),
          },
        }
      : {}),
  }
}

/** Every run the account can see, newest first (GET /runs). */
export function useRunsQuery() {
  const client = useDataClient()
  return useQuery({
    queryKey: queryKeys.runs(),
    queryFn: () => (client === null ? [] : client.listRuns()),
    enabled: client !== null,
  })
}

/** Filtered and paginated runs (GET /runs?...&includeMeta=1). */
export function useRunsPageQuery(query: RunListQuery) {
  const client = useDataClient()
  const filterKey = JSON.stringify(query)
  return useQuery<RunListPage>({
    queryKey: queryKeys.runsPage(filterKey),
    queryFn: () => {
      if (client === null) {
        return {
          runs: [],
          total: 0,
          limit: query.limit ?? 25,
          offset: query.offset ?? 0,
          hasMore: false,
        }
      }
      return client.listRunsPage(query)
    },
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

/** Stops a queued or running heal from the app. Never retries automatically on network failure. */
export function useRunStopMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    retry: false,
    mutationFn: (target: RunControlTarget) => {
      if (client === null) throw new Error('Sign in to stop a heal.')
      const { runId, options } = splitControlTarget(target)
      return client.stopRun(runId, options)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.runsPrefix() }),
  })
}

/** Resumes a stopped or failed heal from the app, as the same run. Never retries automatically. */
export function useRunResumeMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    retry: false,
    mutationFn: (target: RunControlTarget) => {
      if (client === null) throw new Error('Sign in to resume a heal.')
      const { runId, options } = splitControlTarget(target)
      return client.resumeRun(runId, options)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.runsPrefix() }),
  })
}

/** Escalates an active or waiting run to `awaiting_hitl` with a reason. Never retries automatically. */
export function useRunEscalateMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    retry: false,
    mutationFn: (input: { runId: string } & EscalateRunRequest) => {
      if (client === null) throw new Error('Sign in to escalate a heal.')
      const { runId, reason, expectedVersion } = input
      return client.escalateRun(runId, {
        reason,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.runsPrefix() }),
  })
}

/** Records a human HITL decision (`approve`, `request_changes`, `abort`). Never retries automatically. */
export function useRunHitlMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    retry: false,
    mutationFn: (input: { runId: string } & HitlDecisionRequest) => {
      if (client === null) throw new Error('Sign in to record a review decision.')
      const { runId, action, reason, expectedVersion } = input
      return client.hitlDecision(runId, {
        action,
        ...(reason !== undefined ? { reason } : {}),
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.runsPrefix() }),
  })
}

export function useRunCreateMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    retry: false,
    mutationKey: mutationKeys.createRun(),
    mutationFn: (params: CreateRunRequest) => {
      if (client === null) throw new Error('Sign in to start a repair.')
      return client.createRun(params)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runsPrefix() }),
  })
}
