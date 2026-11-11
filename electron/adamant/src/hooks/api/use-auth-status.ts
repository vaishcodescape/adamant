import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ApiUser, type AuthStatus } from '@adamant/shared'
import { bridgeMessage, desktopBridge, type DataSource } from '@/lib/api/data-client'
import { mutationKeys, queryKeys } from '@/lib/query-keys'
import { useSessionModeStore } from '@/stores/auth/session-mode-store'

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
      if (status.state === 'signed-in') useSessionModeStore.getState().setDemo(false)
    })
  }, [queryClient])
}

const DEMO_USER: ApiUser = {
  id: 'demo-user',
  username: 'demo-developer',
  name: 'demo-developer',
  email: null,
  providers: [],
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
  | {
      readonly status: 'signed-in'
      readonly source: DataSource
      readonly apiUrl: string
      readonly user: ApiUser
    }

/** Who is using this window: a live account, the sample-data session, or nobody yet. */
export function useSession(): Session {
  const auth = useAuthStatusQuery()
  const demo = useSessionModeStore((state) => state.demo)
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
    return { status: 'signed-in', source: 'live', apiUrl: status.apiUrl, user: status.user }
  }
  if (status.state === 'pending') {
    return {
      status: 'pending',
      apiUrl: status.apiUrl,
      userCode: status.userCode,
      verificationUrl: status.verificationUrl,
    }
  }
  if (demo) return { status: 'signed-in', source: 'demo', apiUrl: status.apiUrl, user: DEMO_USER }
  return { status: 'signed-out', apiUrl: status.apiUrl, error: status.error ?? null }
}

/** The data source of the current session, or null while nobody is signed in. */
export function useDataSource(): DataSource | null {
  const session = useSession()
  return session.status === 'signed-in' ? session.source : null
}

export function useAuthStartGithubMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: mutationKeys.startGithubSignIn(),
    mutationFn: async (): Promise<AuthStatus> => {
      const bridge = desktopBridge()
      if (!bridge) {
        throw new Error('GitHub sign-in runs in the desktop app. Start it with pnpm dev.')
      }
      useSessionModeStore.getState().setDemo(false)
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
      useSessionModeStore.getState().setDemo(false)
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
      queryClient.removeQueries({ queryKey: ['runs'] })
      queryClient.removeQueries({ queryKey: ['repositories'] })
      queryClient.removeQueries({ queryKey: ['settings'] })
    },
  })
}

export function startDemoSession(): void {
  useSessionModeStore.getState().setDemo(true)
}
