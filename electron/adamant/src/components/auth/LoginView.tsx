import { useState } from 'react'
import { GitHubIcon, GoogleIcon, LoaderIcon } from '../ui/icons'
import { type AuthState } from '../../types/auth'

export interface LoginViewProps {
  state: Extract<AuthState, { status: 'unauthenticated' | 'pending' }>
  isDesktop: boolean
  onGitHub: () => void
  onCancel: () => void
  onDemo: () => void
}

export function LoginView({ state, isDesktop, onGitHub, onCancel, onDemo }: LoginViewProps) {
  const [googleNote, setGoogleNote] = useState(false)
  const [starting, setStarting] = useState(false)

  if (state.status === 'pending') {
    return (
      <div className="auth">
        <div className="auth-card" aria-live="polite">
          <div className="brand-mark is-large" aria-hidden="true">
            A
          </div>
          <h1 className="auth-title">Confirm in your browser</h1>
          <p className="auth-lead">
            GitHub opened in your browser. After you sign in, check that the page shows this code,
            then confirm.
          </p>
          <div className="auth-code" aria-label={`Code ${state.userCode.split('').join(' ')}`}>
            {state.userCode}
          </div>
          <p className="auth-waiting">
            <LoaderIcon size={14} className="spin" />
            Waiting for confirmation
          </p>
          <div className="auth-row">
            <a
              className="btn-secondary"
              href={state.verificationUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open the page again
            </a>
            <button type="button" className="btn-ghost" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    )
  }

  const startGitHub = () => {
    setStarting(true)
    setGoogleNote(false)
    onGitHub()
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="brand-mark is-large" aria-hidden="true">
          A
        </div>
        <h1 className="auth-title">Sign in to Adamant</h1>
        <p className="auth-lead">Turn a red CI build into a tested fix and a pull request.</p>

        {state.error && (
          <div className="notice is-error" role="alert">
            {state.error}
          </div>
        )}

        <div className="auth-actions">
          <button
            type="button"
            className="btn-auth is-github"
            onClick={startGitHub}
            disabled={starting && !state.error}
          >
            {starting && !state.error ? (
              <LoaderIcon size={18} className="spin" />
            ) : (
              <GitHubIcon size={18} />
            )}
            Continue with GitHub
          </button>

          <button
            type="button"
            className="btn-auth"
            onClick={() => setGoogleNote(true)}
            aria-describedby={googleNote ? 'google-note' : undefined}
          >
            <GoogleIcon size={18} />
            Continue with Google
          </button>
          {googleNote && (
            <p id="google-note" className="auth-note" role="status">
              Google sign-in works in a browser, but the API has no desktop flow for it yet (only
              GitHub has one). Use GitHub for now.
            </p>
          )}
        </div>

        <div className="auth-divider">
          <span>or</span>
        </div>

        <button type="button" className="btn-ghost w-full" onClick={onDemo}>
          Explore with sample data
        </button>

        <p className="auth-foot">
          {isDesktop
            ? `Signs in through the Adamant API at ${state.apiUrl ?? 'localhost:8787'}. Your session stays in the desktop app, encrypted by the OS.`
            : 'Open the desktop app (pnpm dev) to sign in. This browser preview runs on sample data.'}
        </p>
      </div>
    </div>
  )
}
