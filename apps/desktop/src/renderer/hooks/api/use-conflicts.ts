import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type ConflictResolution,
  type ConflictSettings,
  type ConflictSettingsStatus,
  type ResolveConflictRequest,
} from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'

const conflictsKey = (repositoryId: string | undefined) =>
  ['repositories', repositoryId ?? '', 'conflicts'] as const
const settingsKey = (repositoryId: string | undefined) =>
  ['repositories', repositoryId ?? '', 'conflict-settings'] as const

/** Heals still on their way: the list is asked again while any request or heal is. */
const MOVING = new Set(['queued', 'running', 'publishing'])
const POLL_MS = 5000
/** While the last read failed (the server is down), ask less often. */
const FAILING_POLL_MS = 30_000

function requireBridge() {
  const bridge = desktopBridge()
  if (!bridge) throw new Error('Conflict resolution runs in the desktop app.')
  return bridge
}

async function fromMain<T>(promise: Promise<T>, fallback: string): Promise<T> {
  try {
    return await promise
  } catch (error) {
    throw new Error(bridgeMessage(error, fallback), { cause: error })
  }
}

function inProgress(conflicts: readonly ConflictResolution[] | undefined): boolean {
  return (conflicts ?? []).some(
    (conflict) =>
      conflict.status === 'requested' || (conflict.run !== null && MOVING.has(conflict.run.status)),
  )
}

/**
 * This repository's merge-conflict requests, newest first, each with its heal once queued.
 * Match a pull request from the activity data by `prNumber` (and `sourceSha` for its current head).
 */
export function useRepositoryConflicts(repositoryId: string | undefined) {
  return useQuery<ConflictResolution[]>({
    queryKey: conflictsKey(repositoryId),
    queryFn: () =>
      fromMain(
        requireBridge().getRepositoryConflicts(repositoryId ?? ''),
        'The merge conflicts could not be loaded.',
      ),
    enabled: Boolean(repositoryId) && desktopBridge() !== null,
    refetchInterval: (query) =>
      inProgress(query.state.data)
        ? query.state.status === 'error'
          ? FAILING_POLL_MS
          : POLL_MS
        : false,
    staleTime: 15_000,
    retry: false,
  })
}

/**
 * Asks for a pull request's conflicts, or two branches', to be resolved by a heal. Resolves with
 * the request at `requested`; the list then shows it `queued` with its heal, or `refused` with
 * `message` saying why.
 */
export function useResolveConflict(repositoryId: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation<ConflictResolution, Error, ResolveConflictRequest>({
    mutationFn: (request) => {
      if (!repositoryId) throw new Error('Choose a repository first.')
      return fromMain(
        requireBridge().resolveRepositoryConflict(repositoryId, request),
        'The conflict could not be sent for resolution.',
      )
    },
    onSuccess: (resolution) => {
      queryClient.setQueryData<ConflictResolution[]>(conflictsKey(repositoryId), (current) => [
        resolution,
        ...(current ?? []).filter((item) => item.id !== resolution.id),
      ])
      void queryClient.invalidateQueries({ queryKey: conflictsKey(repositoryId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs() })
    },
  })
}

/** Whether the background sync resolves this repository's conflicting pull requests itself. */
export function useConflictSettings(repositoryId: string | undefined) {
  return useQuery<ConflictSettingsStatus>({
    queryKey: settingsKey(repositoryId),
    queryFn: () =>
      fromMain(
        requireBridge().getRepositoryConflictSettings(repositoryId ?? ''),
        'The conflict settings could not be loaded.',
      ),
    enabled: Boolean(repositoryId) && desktopBridge() !== null,
    staleTime: 60_000,
    retry: false,
  })
}

export function useSetConflictSettings(repositoryId: string | undefined) {
  const queryClient = useQueryClient()
  return useMutation<ConflictSettingsStatus, Error, ConflictSettings>({
    mutationFn: (settings) => {
      if (!repositoryId) throw new Error('Choose a repository first.')
      return fromMain(
        requireBridge().setRepositoryConflictSettings(repositoryId, settings),
        'The conflict settings could not be saved.',
      )
    },
    onSuccess: (settings) => queryClient.setQueryData(settingsKey(repositoryId), settings),
  })
}
