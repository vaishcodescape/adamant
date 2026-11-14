import { useQuery } from '@tanstack/react-query'
import { type DetectedShell } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { shellQueryKeys } from '@/lib/query-keys/shell'

/**
 * The shell programs main found on this computer. Outside the desktop app there is no main to
 * ask, and the answer is none, which the settings page draws as "System default" alone.
 *
 * Not polled: a shell is installed rarely, and the page has a button that asks again.
 */
export function useDetectedShellsQuery() {
  return useQuery<DetectedShell[]>({
    queryKey: shellQueryKeys.detected(),
    queryFn: async () => {
      const bridge = desktopBridge()
      if (bridge === null) return []
      try {
        return await bridge.listShells()
      } catch (err) {
        throw new Error(bridgeMessage(err, 'Could not look for shells on this computer.'), {
          cause: err,
        })
      }
    },
    staleTime: 60_000,
    retry: false,
  })
}
