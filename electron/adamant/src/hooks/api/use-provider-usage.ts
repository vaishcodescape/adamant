import { useQuery } from '@tanstack/react-query'
import { type ProviderUsage } from '@adamant/shared'
import { desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'

/**
 * What each coding-agent CLI recorded about its own usage on this computer, re-read every
 * minute while the window is visible. Main reads local files only and reuses its answer for a
 * few seconds, so the status bar and the popover asking together cost one read.
 *
 * Outside the desktop app there is no main process to ask: the answer is no providers, which
 * the surfaces draw as their empty state.
 */
export function useProviderUsageQuery() {
  return useQuery<ProviderUsage[]>({
    queryKey: queryKeys.providerUsage(),
    queryFn: () => desktopBridge()?.getProviderUsage() ?? [],
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    retry: false,
  })
}
