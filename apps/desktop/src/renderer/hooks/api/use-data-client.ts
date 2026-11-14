import { useMemo } from 'react'
import { createLiveClient, desktopBridge, type DataClient } from '@/lib/api/data-client'
import { useSignedIn } from '@/hooks/api/use-auth-status'

/** The client for the signed-in account, or null while nobody is signed in. */
export function useDataClient(): DataClient | null {
  const signedIn = useSignedIn()
  return useMemo(() => {
    const bridge = desktopBridge()
    return signedIn && bridge ? createLiveClient(bridge) : null
  }, [signedIn])
}
