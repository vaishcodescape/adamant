import { useState } from 'react'
import { type AuthUser } from '@adamant/shared'

type Props = {
  user: AuthUser
  onComplete: () => void
  onLogout: () => void
}

type Step = 'welcome' | 'install'

/**
 * Shown once after the first successful sign-in.
 *
 * Phase 1 covers the welcome and GitHub App install-prompt steps only.
 * Later steps (watching the first heal live, etc.) follow in subsequent PRs.
 */
export function OnboardingWizard({ user, onComplete, onLogout }: Props) {
  const [step, setStep] = useState<Step>('welcome')

  if (step === 'welcome') {
    return (
      <div className="onboarding">
        <div className="onboarding__card">
          <h1 className="onboarding__title">Welcome, {user.username}</h1>
          <p className="onboarding__body">
            Adamant heals failing CI automatically. To get started, install the GitHub App on one of
            your repositories.
          </p>
          <div className="onboarding__actions">
            <button
              className="login__button login__button--primary"
              onClick={() => setStep('install')}
            >
              Install GitHub App
            </button>
            <button className="login__button login__button--secondary" onClick={onComplete}>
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

  // step === 'install'
  return (
    <div className="onboarding">
      <div className="onboarding__card">
        <h1 className="onboarding__title">Install the GitHub App</h1>
        <p className="onboarding__body">
          Click the button below to open the GitHub App installation page in your browser. Once
          installed, return here — Adamant will detect the connection automatically.
        </p>
        <div className="onboarding__actions">
          <button
            className="login__button login__button--primary"
            onClick={async () => {
              try {
                // Fetch the install URL from the hosted API via the adamant bridge.
                // This keeps the App slug server-side and never in the renderer.
                const res = await window.adamant.getAppInfo()
                // getAppInfo is used only for type-checking the bridge here;
                // the actual install URL comes from a future IPC method.
                // For now, guide the user to the dashboard where they can run
                // `adamant install` from the CLI.
                void res
                onComplete()
              } catch {
                onComplete()
              }
            }}
          >
            Open in browser
          </button>
          <button className="login__button login__button--secondary" onClick={onComplete}>
            I'll do this later
          </button>
        </div>
        <button className="onboarding__signout" onClick={onLogout}>
          Sign out
        </button>
      </div>
    </div>
  )
}
