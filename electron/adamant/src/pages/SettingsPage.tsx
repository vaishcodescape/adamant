import { useEffect, useState } from 'react'
import { useData } from '../services/data-context'
import { type AuthUser } from '../types/auth'
import { CheckCircleIcon, GitHubIcon, KeyIcon, ShieldCheckIcon } from '../components/ui/icons'

export interface SettingsPageProps {
  user: AuthUser
  apiUrl: string | undefined
  onLogout: () => void
}

const SAFETY_RULES = [
  'Pushes only to refs/heads/adamant/<run id>, never force-pushes.',
  'Merges only the PR opened for its own run, after a passing sandbox result.',
  'GitHub installation tokens are minted on demand and never stored.',
]

export function SettingsPage({ user, apiUrl, onLogout }: SettingsPageProps) {
  const client = useData()
  const [autoMerge, setAutoMerge] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    client
      .getSettings()
      .then((s) => {
        if (!cancelled) setAutoMerge(s.autoMerge)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setMessage({
            tone: 'bad',
            text: err instanceof Error ? err.message : 'Could not load settings',
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [client])

  const toggle = async (next: boolean) => {
    setSaving(true)
    setMessage(null)
    try {
      const saved = await client.setAutoMerge(next)
      setAutoMerge(saved.autoMerge)
      setMessage({ tone: 'ok', text: saved.autoMerge ? 'Auto-merge is on.' : 'Auto-merge is off.' })
    } catch (err) {
      setMessage({ tone: 'bad', text: err instanceof Error ? err.message : 'Could not save' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="page is-narrow">
      <header className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">How Adamant merges, and the account it acts for.</p>
        </div>
      </header>

      <section className="panel">
        <h2 className="panel-title">Merging</h2>
        <div className="setting-row">
          <div>
            <p className="setting-name">Merge fixes automatically</p>
            <p className="panel-sub">
              On: once the sandbox passes, Adamant merges its own pull request. Off: the pull
              request waits for your review. Saved to your account, so runs that start while this
              app is closed follow it too.
            </p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={autoMerge === true}
              disabled={autoMerge === null || saving}
              onChange={(e) => void toggle(e.target.checked)}
              aria-label="Merge fixes automatically"
            />
            <span aria-hidden="true" />
          </label>
        </div>
        {message && (
          <p className={`field-note tone-${message.tone}`} role="status">
            {message.text}
          </p>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">
          <GitHubIcon size={16} />
          GitHub App
        </h2>
        <ul className="rules is-checks">
          {SAFETY_RULES.map((rule) => (
            <li key={rule}>
              <CheckCircleIcon size={14} className="tone-ok" />
              {rule}
            </li>
          ))}
        </ul>
        <p className="panel-sub">
          Install status (GET /github/installations/status) is not shown here yet. Install the app
          from the terminal with <code>adamant install owner/repo</code>.
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">
          <ShieldCheckIcon size={16} />
          Account
        </h2>
        <dl className="kv">
          <div>
            <dt>Signed in as</dt>
            <dd>{user.username}</dd>
          </div>
          {user.email && (
            <div>
              <dt>Email</dt>
              <dd>{user.email}</dd>
            </div>
          )}
          <div>
            <dt>Session</dt>
            <dd>
              {user.provider === 'demo'
                ? 'Demo, stored in this window'
                : `GitHub, via ${apiUrl ?? 'the API'}`}
            </dd>
          </div>
          {user.provider !== 'demo' && (
            <div>
              <dt>Token</dt>
              <dd className="inline-status">
                <KeyIcon size={13} />
                Kept by the desktop app, encrypted by the OS
              </dd>
            </div>
          )}
        </dl>
        <div className="panel-foot">
          <button type="button" className="btn-danger" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </section>
    </div>
  )
}
