import { type AuthUser } from '@adamant/shared'
import { useOnboarding } from '../hooks/useOnboarding'

type Props = {
  user: AuthUser
  onComplete: () => void
  onLogout: () => void
}

/**
 * GitHub App onboarding wizard.
 *
 * Wraps the useOnboarding state machine and renders the appropriate step.
 * The session token and install URL never reach this component — they stay in
 * the main process.
 */
export function OnboardingWizard({ user, onComplete, onLogout }: Props) {
  const [state, actions] = useOnboarding()

  // Terminal "done" states — hand control back to the parent shell.
  if (state.status === 'dashboard' || state.status === 'dashboard-deferred') {
    // Call onComplete in the next tick to avoid a setState-during-render cycle.
    Promise.resolve().then(onComplete)
    return null
  }

  if (state.status === 'checking') {
    return (
      <div className="onboarding">
        <div className="onboarding__card onboarding__card--loading" aria-busy="true" />
      </div>
    )
  }

  if (state.status === 'welcome') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <h1 className="onboarding__title">Welcome, {user.username}</h1>
          <p className="onboarding__body">
            Adamant heals failing CI automatically. To get started, connect the GitHub App to one of
            your repositories.
          </p>
          <div className="onboarding__actions">
            <button
              className="login__button login__button--primary"
              onClick={() => void actions.startInstall()}
            >
              Install GitHub App
            </button>
            <button
              className="login__button login__button--secondary"
              onClick={() => void actions.skip()}
            >
              Skip for now
            </button>
          </div>
          <button className="onboarding__signout" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </div>
    )
  }

  if (state.status === 'preparing') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <p className="onboarding__body onboarding__body--muted">Opening GitHub…</p>
        </div>
      </div>
    )
  }

  if (state.status === 'polling') {
    const mins = Math.floor(state.secondsRemaining / 60)
    const secs = state.secondsRemaining % 60
    const countdown = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <h1 className="onboarding__title">Waiting for installation…</h1>
          <p className="onboarding__body">
            Complete the installation in your browser, then return here. This window will update
            automatically.
          </p>
          <p className="onboarding__countdown">{countdown}</p>
          <div className="onboarding__actions">
            <button className="login__button login__button--secondary" onClick={actions.cancel}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (state.status === 'detected') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <h1 className="onboarding__title">Repositories found</h1>
          <p className="onboarding__body">
            A new repository connection was detected. You're all set.
          </p>
        </div>
      </div>
    )
  }

  if (state.status === 'timed-out') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <h1 className="onboarding__title">Detection timed out</h1>
          <p className="onboarding__body">
            No new repository connection was detected within 5 minutes. You can try again.
          </p>
          <div className="onboarding__actions">
            <button className="login__button login__button--primary" onClick={actions.retry}>
              Try again
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (state.status === 'abandoned') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <h1 className="onboarding__title">Connection lost</h1>
          <p className="onboarding__body">
            The server was unreachable for too long. Please check your connection and try again.
          </p>
          <div className="onboarding__actions">
            <button className="login__button login__button--primary" onClick={actions.retry}>
              Try again
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (state.status === 'session-expired') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <p className="onboarding__body">Your session has expired. Please sign in again.</p>
          <div className="onboarding__actions">
            <button className="login__button login__button--primary" onClick={onLogout}>
              Sign in
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (state.status === 'server-permanent') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <h1 className="onboarding__title">Server error</h1>
          <p className="onboarding__body">{state.message}</p>
          <div className="onboarding__actions">
            <button
              className="login__button login__button--secondary"
              onClick={() => void actions.skip()}
            >
              Continue without installing
            </button>
          </div>
          <button className="onboarding__signout" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </div>
    )
  }

  // state.status === 'cancelled'
  return (
    <div className="onboarding">
      <div className="onboarding__card">
        <p className="onboarding__body">Installation check was cancelled.</p>
        <div className="onboarding__actions">
          <button className="login__button login__button--secondary" onClick={actions.retry}>
            Back
          </button>
        </div>
      </div>
    </div>
  )
}
