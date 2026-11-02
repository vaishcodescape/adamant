import { useCallback, useEffect, useState } from 'react'
import { type OnboardingStatus } from '@adamant/shared'

// ---------------------------------------------------------------------------
// State machine
//
// States are intentionally a discriminated union so components pattern-match
// exhaustively without risk of stale fields from a previous state leaking in.
// ---------------------------------------------------------------------------

export type OnboardingState =
  | { status: 'checking' }
  | { status: 'dashboard' }
  /** Repos not yet connected, user chose "skip for now" previously. */
  | { status: 'dashboard-deferred' }
  | { status: 'welcome' }
  /** Taking the snapshot and opening the browser. */
  | { status: 'preparing' }
  | { status: 'polling'; secondsRemaining: number }
  /** New repositories detected — brief confirmation before moving to dashboard. */
  | { status: 'detected' }
  | { status: 'timed-out' }
  | { status: 'abandoned' }
  | { status: 'session-expired' }
  /** A permanent server-side error (e.g. slug not configured). */
  | { status: 'server-permanent'; message: string }
  | { status: 'cancelled' }

export type OnboardingActions = {
  /** Open the GitHub App installation page and start polling. */
  startInstall: () => Promise<void>
  /** Dismiss the wizard ("Skip for now") without connecting repositories. */
  skip: () => Promise<void>
  /** Cancel an in-flight poll and return to the welcome step. */
  cancel: () => void
  /** Reset a terminal error state back to the welcome step. */
  retry: () => void
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * Drives the GitHub App onboarding wizard state machine.
 *
 * On mount, calls checkOnboarding() to determine the initial state:
 *   • repositories present  →  dashboard (wizard complete)
 *   • dismissed flag set     →  dashboard-deferred (wizard skipped)
 *   • neither                →  welcome (show wizard)
 *
 * The snapshot is taken immediately before startInstallPoll() is called so
 * there is no gap between the baseline and the browser opening.
 */
export function useOnboarding(): [OnboardingState, OnboardingActions] {
  const [state, setState] = useState<OnboardingState>({ status: 'checking' })

  // Check onboarding status on mount (once per authentication session).
  useEffect(() => {
    let cancelled = false
    window.adamant.checkOnboarding().then((status: OnboardingStatus) => {
      if (cancelled) return
      if (status.reposPresent) {
        setState({ status: 'dashboard' })
      } else if (status.dismissed) {
        setState({ status: 'dashboard-deferred' })
      } else {
        setState({ status: 'welcome' })
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  const startInstall = useCallback(async () => {
    setState({ status: 'preparing' })

    let snapshotIds: readonly string[]
    try {
      // Snapshot taken before the browser opens — no gap between baseline and install.
      const { repositories } = await window.adamant.listRepositories()
      snapshotIds = repositories.map((r) => r.id)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Unknown error'
      setState({ status: 'server-permanent', message: msg })
      return
    }

    setState({ status: 'polling', secondsRemaining: 300 })

    const unsub = window.adamant.onInstallProgress(({ secondsRemaining }) => {
      setState((s) => (s.status === 'polling' ? { status: 'polling', secondsRemaining } : s))
    })

    try {
      await window.adamant.startInstallPoll({ snapshotIds })
      unsub()
      setState({ status: 'detected' })

      // Confirm the detection and move to the appropriate final state.
      const status = await window.adamant.checkOnboarding()
      setState(status.reposPresent ? { status: 'dashboard' } : { status: 'welcome' })
    } catch (e) {
      unsub()
      const msg = e instanceof Error ? e.message : 'Unknown error'
      // Classify by error message — error constants are kept in main and only
      // safe strings reach the renderer.
      if (msg.toLowerCase().includes('session')) {
        setState({ status: 'session-expired' })
      } else if (msg.toLowerCase().includes('cancelled')) {
        setState({ status: 'cancelled' })
      } else if (msg.toLowerCase().includes('5 minutes')) {
        setState({ status: 'timed-out' })
      } else if (msg.toLowerCase().includes('unreachable')) {
        setState({ status: 'abandoned' })
      } else {
        setState({ status: 'server-permanent', message: msg })
      }
    }
  }, [])

  const skip = useCallback(async () => {
    await window.adamant.dismissOnboarding()
    setState({ status: 'dashboard-deferred' })
  }, [])

  const cancel = useCallback(() => {
    // Fire-and-forget — the poll rejection (ERROR_CANCELLED) is handled in
    // startInstall's catch block above.
    window.adamant.cancelInstallPoll()
    setState({ status: 'welcome' })
  }, [])

  const retry = useCallback(() => {
    setState({ status: 'welcome' })
  }, [])

  const actions: OnboardingActions = { startInstall, skip, cancel, retry }
  return [state, actions]
}
