import { type ReactNode } from 'react'
import { type AuthUser, type DataSource } from '../../types/auth'
import { type RepositoryItem } from '../../types/workbench'
import { PAGE_TITLES, type NavView } from '../../lib/nav'

// Placeholder owned by Yuvansh (sidebar UI). Plain navigation with the same
// props as the real shell, so routing (App.tsx) works; his commit replaces it.

export interface AntigravityShellProps {
  user: AuthUser
  source: DataSource
  apiUrl: string | undefined
  repository: RepositoryItem | null
  currentView: NavView
  onNavigate: (view: NavView) => void
  onLogout: () => void
  onOpenCommandPalette: () => void
  onTriggerQuickRepair: () => void
  activeRunsCount: number
  error: string | null
  onDismissError: () => void
  children: ReactNode
}

const ORDER: NavView[] = ['dashboard', 'runs', 'activity', 'evidence', 'sandboxes', 'settings']

export function AntigravityShell({
  user,
  source,
  apiUrl,
  repository,
  currentView,
  onNavigate,
  onLogout,
  onOpenCommandPalette,
  onTriggerQuickRepair,
  activeRunsCount,
  error,
  onDismissError,
  children,
}: AntigravityShellProps) {
  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Navigation">
        <strong>Adamant</strong>
        <button type="button" onClick={onTriggerQuickRepair}>
          Start a repair
        </button>
        <nav className="sidebar-nav" aria-label="Main">
          {ORDER.map((view) => (
            <button
              key={view}
              type="button"
              className={`nav-item ${currentView === view ? 'is-active' : ''}`}
              aria-current={currentView === view ? 'page' : undefined}
              onClick={() => onNavigate(view)}
            >
              {PAGE_TITLES[view]}
              {view === 'runs' && activeRunsCount > 0 ? ` (${activeRunsCount})` : ''}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span>{source === 'live' ? `Live · ${apiUrl ?? 'API'}` : 'Sample data'}</span>
          <span>{user.username}</span>
          <button type="button" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <span>
            {repository ? `${repository.owner}/${repository.name} / ` : ''}
            {PAGE_TITLES[currentView]}
          </span>
          <button type="button" onClick={onOpenCommandPalette}>
            Search (Ctrl K)
          </button>
        </header>
        {source === 'demo' && (
          <div className="notice is-demo" role="status">
            You're looking at sample data.{' '}
            <button type="button" onClick={onLogout}>
              Sign in with GitHub for live runs
            </button>
          </div>
        )}
        {error && (
          <div className="notice is-error" role="alert">
            {error}{' '}
            <button type="button" onClick={onDismissError}>
              Dismiss
            </button>
          </div>
        )}
        <main className="content">{children}</main>
      </div>
    </div>
  )
}
