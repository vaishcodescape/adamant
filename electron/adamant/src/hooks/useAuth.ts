import { useCallback, useEffect, useRef, useState } from 'react'
import { type AuthLoginProgress, type AuthUser } from '@adamant/shared'

export type AuthState =
  | { status: 'loading' }
  | { status: 'unauthenticated' }
  | {
      status: 'logging-in'
      /** The XXXX-XXXX code to show the user while the browser is open. */
      userCode: string | null
    }
  | { status: 'authenticated'; user: AuthUser }
  | { status: 'error'; message: string }

export type AuthActions = {
  login: () => void
  cancelLogin: () => void
  logout: () => void
}

/**
 * Manages authentication state for the renderer.
 *
 * On mount it calls `window.adamant.getUser()` to restore a session from
 * safeStorage. The renderer never sees the session token — only the resulting
 * AuthUser.
 *
 * Security note: all API calls are made in the main process via IPC; the
 * renderer only requests actions and receives typed results.
 */
export function useAuth(): [AuthState, AuthActions] {
  const [state, setState] = useState<AuthState>({ status: 'loading' })

  // Tracks whether the component is still mounted — prevents state updates
  // on an unmounted component, matching the pattern in App.tsx.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // On mount, attempt to restore a session from safeStorage.
  useEffect(() => {
    let cancelled = false
    window.adamant
      .getUser()
      .then((user) => {
        if (cancelled) return
        setState(user ? { status: 'authenticated', user } : { status: 'unauthenticated' })
      })
      .catch(() => {
        // getUser() is documented to never throw, but be defensive.
        if (!cancelled) setState({ status: 'unauthenticated' })
      })
    return () => {
      cancelled = true
    }
  }, [])

  const login = useCallback(() => {
    if (!mounted.current) return

    setState({ status: 'logging-in', userCode: null })

    // Subscribe to user-code pushes from main before invoking login() so we
    // don't miss the first push that arrives right after the browser opens.
    const unsubscribe = window.adamant.onLoginProgress((progress: AuthLoginProgress) => {
      if (mounted.current) {
        setState({ status: 'logging-in', userCode: progress.userCode })
      }
    })

    window.adamant
      .login()
      .then((user) => {
        unsubscribe()
        if (mounted.current) setState({ status: 'authenticated', user })
      })
      .catch((cause: unknown) => {
        unsubscribe()
        if (!mounted.current) return
        const message =
          cause instanceof Error ? cause.message : 'An unexpected error occurred during sign-in.'
        // A cancellation is not an error — go back to unauthenticated quietly.
        if (message.includes('cancelled') || message.includes('canceled')) {
          setState({ status: 'unauthenticated' })
        } else {
          setState({ status: 'error', message })
        }
      })
  }, [])

  const cancelLogin = useCallback(() => {
    // Fire-and-forget: main ignores the cancel if no login is in flight.
    window.adamant.cancelLogin().catch(() => {})
  }, [])

  const logout = useCallback(() => {
    setState({ status: 'loading' })
    window.adamant
      .logout()
      .then(() => {
        if (mounted.current) setState({ status: 'unauthenticated' })
      })
      .catch(() => {
        if (mounted.current) setState({ status: 'unauthenticated' })
      })
  }, [])

  return [state, { login, cancelLogin, logout }]
}
