import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type AdamantApi,
  type ProviderId,
  type ProviderModelList,
  type ProviderProfile,
  type ProviderProfilesSnapshot,
} from '@adamant/desktop-contract'
import { desktopBridge } from '@/lib/api/data-client'
import { FALLBACK_MODELS, type ModelOption } from '@/lib/providers/model-catalog'
import { queryKeys } from '@/lib/query-keys'

function requireBridge(): AdamantApi {
  const bridge = desktopBridge()
  if (!bridge) throw new Error('Provider accounts are managed in the desktop app.')
  return bridge
}

/**
 * Every provider's accounts and which one each runs as. Main pushes each change (a sign-in
 * finishing, an account added elsewhere), and the cache follows it.
 */
export function useProviderProfilesQuery() {
  const queryClient = useQueryClient()
  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) return
    return bridge.onProviderProfilesChanged((snapshot) => {
      queryClient.setQueryData(queryKeys.providerProfiles(), snapshot)
    })
  }, [queryClient])
  return useQuery<ProviderProfilesSnapshot>({
    queryKey: queryKeys.providerProfiles(),
    queryFn: () => requireBridge().listProviderProfiles(),
    staleTime: 60_000,
    retry: false,
    enabled: desktopBridge() !== null,
  })
}

export function providerAccounts(
  snapshot: ProviderProfilesSnapshot | undefined,
  providerId: ProviderId,
): ProviderProfile[] {
  return (snapshot?.profiles ?? []).filter((profile) => profile.providerId === providerId)
}

/** The account a provider runs as: the chosen one, or the Terminal account (none for Cursor). */
export function selectedAccount(
  snapshot: ProviderProfilesSnapshot | undefined,
  providerId: ProviderId,
): ProviderProfile | null {
  const accounts = providerAccounts(snapshot, providerId)
  const chosen = snapshot?.selected[providerId] ?? null
  return accounts.find((profile) => profile.id === chosen) ?? accounts[0] ?? null
}

/** The models a provider's CLI offers the account it runs as. */
export function useProviderModels(providerId: ProviderId): {
  readonly models: ReadonlyArray<ModelOption>
  readonly error: string | null
  readonly loading: boolean
} {
  const profiles = useProviderProfilesQuery()
  const profileId = profiles.data?.selected[providerId] ?? null
  const list = useQuery<ProviderModelList>({
    queryKey: queryKeys.providerModels(providerId, profileId),
    queryFn: () => requireBridge().listProviderModels(providerId, profileId),
    staleTime: 5 * 60_000,
    retry: false,
    enabled: desktopBridge() !== null,
  })
  return {
    models:
      providerId === 'openrouter'
        ? [...FALLBACK_MODELS.openrouter, ...(list.data?.models ?? [])]
        : (list.data?.models ?? FALLBACK_MODELS[providerId]),
    error: list.data?.error ?? (list.error ? list.error.message : null),
    loading: list.isPending && list.fetchStatus === 'fetching',
  }
}

/** One mutation per account action; each answers with the new snapshot. */
export function useProviderProfileAction<Args extends unknown[]>(
  action: (bridge: AdamantApi, ...args: Args) => Promise<ProviderProfilesSnapshot>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (args: Args) => action(requireBridge(), ...args),
    onSuccess: (snapshot) => {
      queryClient.setQueryData(queryKeys.providerProfiles(), snapshot)
      void queryClient.invalidateQueries({ queryKey: ['providers', 'models'] })
    },
  })
}
