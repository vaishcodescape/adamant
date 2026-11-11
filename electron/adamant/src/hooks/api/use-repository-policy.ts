import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type RepositoryHealSettings, type RepositoryHealStatus } from '@adamant/shared'
import { useDataSource } from '@/hooks/api/use-auth-status'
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

export function useRepositoryPolicy(repositoryId: string | null) {
  const source = useDataSource()
  return useQuery({
    queryKey: [POLICY_KEY, source, repositoryId],
    queryFn: () => {
      const bridge = desktopBridge()
      if (!bridge || !repositoryId) throw new Error('Choose a connected repository.')
      return bridge.getRepositoryHealSettings(repositoryId)
    },
    enabled: source === 'live' && repositoryId !== null,
    staleTime: 60_000,
    retry: false,
  })
}

/** Every connected repository's healing switch, daily limit and today's use of it. */
export function useRepositoryPolicies() {
  const source = useDataSource()
  return useQuery({
    queryKey: [POLICY_LIST_KEY, source],
    queryFn: () => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Open the desktop app to see automatic healing.')
      return bridge.listRepositoryHealSettings()
    },
    enabled: source === 'live',
    staleTime: 30_000,
    retry: false,
  })
}

/** Saves a repository's healing settings: whether it heals, on which model, how often a day. */
export function useRepositoryPolicyMutation(repositoryId: string) {
  const source = useDataSource()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (settings: RepositoryHealSettings) => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Open the desktop app to change automatic healing.')
      return bridge.setRepositoryHealSettings(repositoryId, healSettingsOf(settings))
    },
    onSuccess: (status: RepositoryHealStatus) => {
      queryClient.setQueryData([POLICY_KEY, source, repositoryId], status)
      void queryClient.invalidateQueries({ queryKey: [POLICY_LIST_KEY, source] })
    },
  })
}

/** Switches healing off on every repository this user manages. */
export function useStopAllHealing() {
  const source = useDataSource()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Open the desktop app to stop automatic healing.')
      return bridge.stopAllRepositoryHealing()
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [POLICY_KEY, source] })
      void queryClient.invalidateQueries({ queryKey: [POLICY_LIST_KEY, source] })
    },
  })
}
