import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type HealModelChoice,
  type HealModelSettings,
  type RepositoryHealSettings,
  type RepositoryHealStatus,
} from '@adamant/desktop-contract'
import { useSignedIn } from '@/hooks/api/use-auth-status'
import { desktopBridge } from '@/lib/api/data-client'

const POLICY_KEY = 'repository-heal-policy'
const POLICY_LIST_KEY = 'repository-heal-policies'

/**
 * Only the fields main accepts. A status carries its use of the daily limit too, and main's
 * check is strict, so a status spread back into a save would otherwise be refused.
 */
export function healSettingsOf(settings: RepositoryHealSettings): RepositoryHealSettings {
  return {
    automatic: settings.automatic,
    modelSettings: settings.modelSettings,
    maxHealsPerDay: settings.maxHealsPerDay,
  }
}

/**
 * The settings with a new primary choice. The fallbacks and the limit policy stay, except a
 * fallback that is now the primary itself, which would only be tried twice.
 */
export function withPrimaryChoice(
  settings: HealModelSettings,
  choice: HealModelChoice,
): HealModelSettings {
  const fallbacks = (settings.fallbacks ?? []).filter(
    (fallback) =>
      fallback.provider !== choice.provider || (fallback.model ?? '') !== (choice.model ?? ''),
  )
  return {
    ...choice,
    ...(fallbacks.length > 0 ? { fallbacks } : {}),
    ...(settings.onLimit === undefined ? {} : { onLimit: settings.onLimit }),
  }
}

export function useRepositoryPolicy(repositoryId: string | null) {
  const signedIn = useSignedIn()
  return useQuery({
    queryKey: [POLICY_KEY, repositoryId],
    queryFn: () => {
      const bridge = desktopBridge()
      if (!bridge || !repositoryId) throw new Error('Choose a connected repository.')
      return bridge.getRepositoryHealSettings(repositoryId)
    },
    enabled: signedIn && repositoryId !== null,
    staleTime: 60_000,
    retry: false,
  })
}

/** Every connected repository's healing switch, daily limit and today's use of it. */
export function useRepositoryPolicies() {
  const signedIn = useSignedIn()
  return useQuery({
    queryKey: [POLICY_LIST_KEY],
    queryFn: () => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Open the desktop app to see automatic healing.')
      return bridge.listRepositoryHealSettings()
    },
    enabled: signedIn,
    staleTime: 30_000,
    retry: false,
  })
}

/** Saves a repository's healing settings: whether it heals, on which model, how often a day. */
export function useRepositoryPolicyMutation(repositoryId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (settings: RepositoryHealSettings) => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Open the desktop app to change automatic healing.')
      return bridge.setRepositoryHealSettings(repositoryId, healSettingsOf(settings))
    },
    onSuccess: (status: RepositoryHealStatus) => {
      queryClient.setQueryData([POLICY_KEY, repositoryId], status)
      void queryClient.invalidateQueries({ queryKey: [POLICY_LIST_KEY] })
    },
  })
}

/** Switches healing off on every repository this user manages. */
export function useStopAllHealing() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Open the desktop app to stop automatic healing.')
      return bridge.stopAllRepositoryHealing()
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [POLICY_KEY] })
      void queryClient.invalidateQueries({ queryKey: [POLICY_LIST_KEY] })
    },
  })
}
