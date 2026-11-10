import { useCallback, useEffect, useState } from 'react'
import { type AuthStatus } from '@adamant/shared'
import { bridgeMessage, desktopBridge } from '../services/api'
import { type AuthState, type AuthUser } from '../types/auth'

const DEMO_KEY = 'adamant_demo_session'

const DEMO_USER: AuthUser = { id: 'demo-user', username: 'demo-developer', provider: 'demo' }

function readDemo(): boolean {
  try {
    return localStorage.getItem(DEMO_KEY) === '1'
  } catch {
    return false
  }
}

function writeDemo(on: boolean) {
  try {
    if (on) localStorage.setItem(DEMO_KEY, '1')
    else localStorage.removeItem(DEMO_KEY)
  } catch {
    // The demo session just won't survive a reload.
  }
}

/** Main's view of sign-in, turned into the renderer's. A live session wins over demo. */
function fromStatus(status: AuthStatus): AuthState {
  if (status.state === 'signed-in') {
    const { user } = status
    return {
      status: 'authenticated',
      source: 'live',
      apiUrl: status.apiUrl,
      user: {
        id: user.id,
        username: user.username,
        ...(user.email ? { email: user.email } : {}),
        provider: user.providers.includes('github') ? 'github' : 'google',
      },
    }
  }
  if (status.state === 'pending') {
    return {
      status: 'pending',
      userCode: status.userCode,
      verificationUrl: status.verificationUrl,
    }
  }
  if (readDemo()) return { status: 'authenticated', source: 'demo', user: DEMO_USER }
  return {
    status: 'unauthenticated',
    apiUrl: status.apiUrl,
    ...(status.error ? { error: status.error } : {}),
  }
}

export function useAuth() {
  const [state, setState] = useState<AuthState>({ status: 'loading' })

  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) {
      // Plain browser (vite dev without Electron): only demo mode can work.
      void Promise.resolve().then(() =>
        setState(
          readDemo()
            ? { status: 'authenticated', source: 'demo', user: DEMO_USER }
            : { status: 'unauthenticated' },
        ),
      )
      return
    }

    let cancelled = false
    bridge
      .getAuthStatus()
      .then((status) => {
        if (!cancelled) setState(fromStatus(status))
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            status: 'unauthenticated',
            error: bridgeMessage(err, 'Could not restore your session.'),
          })
        }
      })
    const unsubscribe = bridge.onAuthChanged((status) => {
      if (!cancelled) setState(fromStatus(status))
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const signInWithGitHub = useCallback(async () => {
    const bridge = desktopBridge()
    if (!bridge) {
      setState({
        status: 'unauthenticated',
        error: 'GitHub sign-in runs in the desktop app. Start it with pnpm dev.',
      })
      return
    }
    writeDemo(false)
    try {
      setState(fromStatus(await bridge.startGithubSignIn()))
    } catch (err) {
      setState({ status: 'unauthenticated', error: bridgeMessage(err, 'Could not start sign-in.') })
    }
  }, [])

  const cancelSignIn = useCallback(async () => {
    const bridge = desktopBridge()
    if (bridge) setState(fromStatus(await bridge.cancelSignIn()))
  }, [])

  const startDemoSession = useCallback(() => {
    writeDemo(true)
    setState({ status: 'authenticated', source: 'demo', user: DEMO_USER })
  }, [])

  // Signing out locally never waits on, or fails because of, the server.
  const logout = useCallback(async () => {
    writeDemo(false)
    const bridge = desktopBridge()
    if (bridge) {
      try {
        setState(fromStatus(await bridge.signOut()))
        return
      } catch (err) {
        console.error('Sign-out request failed; clearing the local session anyway', err)
      }
    }
    setState({ status: 'unauthenticated' })
  }, [])

  return { state, signInWithGitHub, cancelSignIn, startDemoSession, logout }
}
