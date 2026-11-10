// Adamant's sign-out, shared by the keybinding action and the palette. The session token stays
// in main; this only asks main to drop it and clears the renderer's view of who is signed in.
import { type AuthStatus } from '@adamant/shared'
import { desktopBridge } from '@/lib/api/data-client'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/lib/query-keys'
import { useSessionModeStore } from '@/stores/auth/session-mode-store'

const SIGNED_OUT_API = 'http://localhost:8787'

/** Leave a live account and the sample-data session. Local clear wins if the server is down. */
export async function signOutOfSession(): Promise<void> {
  useSessionModeStore.getState().setDemo(false)
  const current = queryClient.getQueryData<AuthStatus>(queryKeys.authStatus())
  const bridge = desktopBridge()
  let status: AuthStatus
  if (!bridge) {
    status = { state: 'signed-out', apiUrl: current?.apiUrl ?? SIGNED_OUT_API }
  } else {
    try {
      status = await bridge.signOut()
    } catch (error) {
      console.error('Sign-out request failed; clearing the local session anyway', error)
      status = { state: 'signed-out', apiUrl: current?.apiUrl ?? SIGNED_OUT_API }
    }
  }
  queryClient.setQueryData(queryKeys.authStatus(), status)
  queryClient.removeQueries({ queryKey: ['runs'] })
  queryClient.removeQueries({ queryKey: ['repositories'] })
  queryClient.removeQueries({ queryKey: ['settings'] })
}

/**
 * A live account cannot see sample data (`useSession` prefers the live sign-in), so exploring
 * it means signing out and then entering the sample session.
 */
export async function exploreSampleData(): Promise<void> {
  await signOutOfSession()
  useSessionModeStore.getState().setDemo(true)
}
