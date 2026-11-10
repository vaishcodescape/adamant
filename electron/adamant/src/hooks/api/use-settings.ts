import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDataClient } from '@/hooks/api/use-data-client'
import { mutationKeys, queryKeys } from '@/lib/query-keys'

/** The account's settings on the API (today: whether Adamant merges its own PRs). */
export function useSettingsQuery() {
  const client = useDataClient()
  return useQuery({
    queryKey: queryKeys.settings(client?.source ?? 'live'),
    queryFn: () => {
      if (client === null) throw new Error('Sign in to load settings')
      return client.getSettings()
    },
    enabled: client !== null,
  })
}

export function useSettingsSetAutoMergeMutation() {
  const client = useDataClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.setAutoMerge(),
    mutationFn: (autoMerge: boolean) => {
      if (client === null) throw new Error('Sign in to change settings')
      return client.setAutoMerge(autoMerge)
    },
    onSuccess: (saved) => {
      if (client !== null) queryClient.setQueryData(queryKeys.settings(client.source), saved)
    },
  })
}
