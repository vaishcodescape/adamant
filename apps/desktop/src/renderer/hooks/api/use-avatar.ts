import { useQuery } from '@tanstack/react-query'
import { useSession } from '@/hooks/api/use-auth-status'
import { desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'

/**
 * The signed-in account's picture as a `data:` URL, fetched once by main (the renderer's CSP
 * allows no remote images). `null` for a non-GitHub account, or offline.
 */
export function useAvatarQuery() {
  const session = useSession()
  const userId = session.status === 'signed-in' ? session.user.id : ''
  return useQuery<string | null>({
    queryKey: queryKeys.avatar(userId),
    queryFn: () => desktopBridge()?.getAvatar() ?? null,
    enabled: session.status === 'signed-in',
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
}
