import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type ProviderUsage } from '@adamant/desktop-contract'
import { desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'

/**
 * Each coding-agent CLI's usage, re-read every minute while the window is visible: its account's
 * live limits where the CLI reports them, and what it recorded on this computer. Main reuses its
 * answer for a few seconds and a live reading for a few minutes, so the status bar and the
 * popover asking together cost one read.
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

/**
 * Reads every provider's usage again now, live limits included, and puts the answer where the
 * status bar and the popover read it. The minute's poll reuses a recent live reading; this is
 * the person asking for a new one.
 */
export function useRefreshProviderUsage(): () => Promise<void> {
  const client = useQueryClient()
  return async () => {
    const usage = await desktopBridge()?.getProviderUsage({ force: true })
    if (usage !== undefined) client.setQueryData(queryKeys.providerUsage(), usage)
  }
}
