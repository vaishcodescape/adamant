import { useState } from 'react'
import { type AppInfo } from '@adamant/shared'
import { LoginScreen } from './components/LoginScreen'
import { OnboardingWizard } from './components/OnboardingWizard'
import { TitleBar } from './components/TitleBar'
import { useAuth } from './hooks/useAuth'

/**
 * Application shell.
 *
 * Routing logic:
 *  loading          → blank (avoids a flash of the login screen on session restore)
 *  unauthenticated  → <LoginScreen>
 *  logging-in       → <LoginScreen> (shows progress / user-code)
 *  error            → <LoginScreen> (shows error message)
 *  authenticated    → onboarding check, then <Dashboard>
 *
 * The session token never reaches this component — useAuth returns only AuthUser.
 */
export function App() {
  const [authState, authActions] = useAuth()

  // Track whether the user has seen the onboarding wizard this session.
  // A persisted flag (e.g. localStorage) can be added when the wizard is
  // complete; for now we show it once per app launch after first sign-in.
  const [onboardingDone, setOnboardingDone] = useState(false)

  if (authState.status === 'loading') {
    // Blank while we restore the session — avoids a flash to the login screen.
    return (
      <div className="app">
        <TitleBar />
      </div>
    )
  }

  if (
    authState.status === 'unauthenticated' ||
    authState.status === 'logging-in' ||
    authState.status === 'error'
  ) {
    return (
      <div className="app">
        <TitleBar />
        <LoginScreen state={authState} actions={authActions} />
      </div>
    )
  }

  // authState.status === 'authenticated'
  const { user } = authState

  if (!onboardingDone) {
    return (
      <div className="app">
        <TitleBar />
        <OnboardingWizard
          user={user}
          onComplete={() => setOnboardingDone(true)}
          onLogout={authActions.logout}
        />
      </div>
    )
  }

  return (
    <div className="app">
      <TitleBar />
      <Dashboard user={user} onLogout={authActions.logout} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Dashboard — preserves the existing runtime-info panel from the original
// App.tsx. Extracted here so authentication routing above stays readable.
// ---------------------------------------------------------------------------

import { useEffect, useState as useLocalState } from 'react'
import { loadAppInfo } from './bridge'

function Dashboard({ user, onLogout }: { user: { username: string }; onLogout: () => void }) {
  const [info, setInfo] = useLocalState<AppInfo | null>(null)
  const [error, setError] = useLocalState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    loadAppInfo(window.adamant)
      .then((result) => {
        if (!cancelled) setInfo(result)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      cancelled = true
    }
  }, [setInfo, setError])

  return (
    <main className="app__body">
      <div className="app__header">
        <h1 className="app__title">Adamant</h1>
        <div className="app__user">
          <span className="app__username">{user.username}</span>
          <button className="login__button login__button--secondary" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </div>
      <p className="app__tagline">Self-healing codebase agent for developers.</p>

      <section className="panel">
        <h2 className="panel__heading">Runtime</h2>
        {error && <p className="panel__error">Bridge unavailable: {error}</p>}
        {!error && !info && <p className="panel__muted">Loading…</p>}
        {info && (
          <dl className="panel__grid">
            <Row
              label="Version"
              value={`${info.version} (${info.isPackaged ? 'packaged' : 'dev'})`}
            />
            <Row label="Platform" value={`${info.platform} · ${info.arch}`} />
            <Row label="Electron" value={info.versions.electron} />
            <Row label="Chromium" value={info.versions.chrome} />
            <Row label="Node" value={info.versions.node} />
          </dl>
        )}
      </section>
    </main>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="panel__key">{label}</dt>
      <dd className="panel__value">{value}</dd>
    </>
  )
}
