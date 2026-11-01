import { type AuthActions, type AuthState } from '../hooks/useAuth'

type Props = {
  state: AuthState & { status: 'unauthenticated' | 'logging-in' | 'error' }
  actions: AuthActions
}

/**
 * The entry screen shown when the user is not authenticated.
 *
 * Security: this component never handles session tokens. It requests the login
 * action via `window.adamant.login()` (through the useAuth hook) and receives
 * only the resulting AuthUser. The token stays in the main process.
 */
export function LoginScreen({ state, actions }: Props) {
  const isLoggingIn = state.status === 'logging-in'
  const userCode = state.status === 'logging-in' ? state.userCode : null
  const errorMessage = state.status === 'error' ? state.message : null

  return (
    <div className="login">
      <div className="login__card">
        <h1 className="login__title">Adamant</h1>
        <p className="login__tagline">Self-healing codebase agent for developers.</p>

        {errorMessage && (
          <p className="login__error" role="alert">
            {errorMessage}
          </p>
        )}

        {isLoggingIn ? (
          <div className="login__progress">
            <p className="login__progress-label">
              Your browser is opening for sign-in. Check that it shows this code:
            </p>
            {userCode ? (
              <p className="login__code" aria-label="Verification code">
                {userCode}
              </p>
            ) : (
              <p className="login__progress-label login__progress-label--muted">
                Preparing sign-in…
              </p>
            )}
            <button
              className="login__button login__button--secondary"
              onClick={actions.cancelLogin}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button className="login__button login__button--primary" onClick={actions.login}>
            Sign in with GitHub
          </button>
        )}
      </div>
    </div>
  )
}
