import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ApiUser, type AuthStatus } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { accountQueryRoots, mutationKeys, queryKeys } from '@/lib/query-keys'

/** What main says when there is no main: a plain browser tab running the Vite preview. */
const NO_BRIDGE_STATUS: AuthStatus = { state: 'signed-out', apiUrl: 'http://localhost:8787' }

async function readAuthStatus(): Promise<AuthStatus> {
  const bridge = desktopBridge()
  if (!bridge) return NO_BRIDGE_STATUS
  return bridge.getAuthStatus()
}

/** Main's view of sign-in. The session token never reaches the renderer. */
export function useAuthStatusQuery() {
  return useQuery({
    queryKey: queryKeys.authStatus(),
    queryFn: readAuthStatus,
    staleTime: Number.POSITIVE_INFINITY,
    // A failed session restore returns signed-out with an error, so query retries do not run.
    refetchInterval: (query) => {
      const status = query.state.data
      return status?.state === 'signed-out' && status.error ? 15_000 : false
    },
  })
}

/** Mounted once: main pushes every sign-in change, and the cache follows it. */
export function useAuthStatusSubscription(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) return
    return bridge.onAuthChanged((status) => {
      queryClient.setQueryData(queryKeys.authStatus(), status)
    })
  }, [queryClient])
}

export type Session =
  | { readonly status: 'loading' }
  | { readonly status: 'signed-out'; readonly apiUrl: string; readonly error: string | null }
  | {
      readonly status: 'pending'
      readonly apiUrl: string
      readonly userCode: string
      readonly verificationUrl: string
    }
  | { readonly status: 'signed-in'; readonly apiUrl: string; readonly user: ApiUser }

/** Who is using this window: an account, one signing in, or nobody yet. */
export function useSession(): Session {
  const auth = useAuthStatusQuery()
  const status = auth.data
  if (status === undefined) {
    if (auth.isError) {
      return {
        status: 'signed-out',
        apiUrl: NO_BRIDGE_STATUS.apiUrl,
        error: bridgeMessage(auth.error, 'Could not restore your session.'),
      }
    }
    return { status: 'loading' }
  }
  if (status.state === 'signed-in') {
    return { status: 'signed-in', apiUrl: status.apiUrl, user: status.user }
  }
  if (status.state === 'pending') {
    return {
      status: 'pending',
      apiUrl: status.apiUrl,
      userCode: status.userCode,
      verificationUrl: status.verificationUrl,
    }
  }
  return { status: 'signed-out', apiUrl: status.apiUrl, error: status.error ?? null }
}

/** Whether an account is signed in, so the API can be asked for its data. */
export function useSignedIn(): boolean {
  return useSession().status === 'signed-in'
}

export function useAuthStartGithubMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.startGithubSignIn(),
    mutationFn: async (): Promise<AuthStatus> => {
      const bridge = desktopBridge()
      if (!bridge) {
        throw new Error('Sign in from the Adamant desktop app.')
      }
      return bridge.startGithubSignIn()
    },
    onSuccess: (status) => queryClient.setQueryData(queryKeys.authStatus(), status),
    onError: (error) => {
      const current = queryClient.getQueryData<AuthStatus>(queryKeys.authStatus())
      const next: AuthStatus = {
        state: 'signed-out',
        apiUrl: current?.apiUrl ?? NO_BRIDGE_STATUS.apiUrl,
        error: bridgeMessage(error, 'Could not start sign-in.'),
      }
      queryClient.setQueryData<AuthStatus>(queryKeys.authStatus(), next)
    },
  })
}

export function useAuthCancelMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.cancelSignIn(),
    mutationFn: async (): Promise<AuthStatus> => {
      const bridge = desktopBridge()
      return bridge ? bridge.cancelSignIn() : NO_BRIDGE_STATUS
    },
    onSuccess: (status) => queryClient.setQueryData(queryKeys.authStatus(), status),
  })
}

/** Signing out locally never waits on, or fails because of, the server. */
export function useAuthSignOutMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.signOut(),
    mutationFn: async (): Promise<AuthStatus> => {
      const bridge = desktopBridge()
      if (!bridge) return NO_BRIDGE_STATUS
      try {
        return await bridge.signOut()
      } catch (error) {
        console.error('Sign-out request failed; clearing the local session anyway', error)
        const current = queryClient.getQueryData<AuthStatus>(queryKeys.authStatus())
        return { state: 'signed-out', apiUrl: current?.apiUrl ?? NO_BRIDGE_STATUS.apiUrl }
      }
    },
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.authStatus(), status)
      for (const root of accountQueryRoots) queryClient.removeQueries({ queryKey: [root] })
    },
  })
}

/** Deletes the account after the GitHub username matches, then leaves the session signed out. */
export function useDeleteAccountMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.deleteAccount(),
    mutationFn: async (githubLogin: string): Promise<AuthStatus> => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Account deletion needs the Adamant app.')
      return bridge.deleteAccount(githubLogin)
    },
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.authStatus(), status)
      queryClient.removeQueries({ queryKey: queryKeys.providerProfiles() })
      queryClient.removeQueries({ queryKey: queryKeys.providerUsage() })
      for (const root of accountQueryRoots) queryClient.removeQueries({ queryKey: [root] })
    },
  })
}
