import { useEffect, useMemo, useState } from 'react'
import { useAuth } from './hooks/useAuth'
import { useRuns } from './hooks/useRuns'
import { createDemoClient, createLiveClient, desktopBridge, isActiveStatus } from './services/api'
import { DataContext } from './services/data-context'
import { type AuthUser, type DataSource } from './types/auth'
import { LoginView } from './components/auth/LoginView'
import { AntigravityShell } from './components/layout/AntigravityShell'
import { type NavView } from './lib/nav'
import { CommandPalette } from './components/common/CommandPalette'
import { DashboardPage } from './pages/DashboardPage'
import { RunsDiffsPage } from './pages/RunsDiffsPage'
import { ActivityStreamPage } from './pages/ActivityStreamPage'
import { SandboxesPage } from './pages/SandboxesPage'
import { SettingsPage } from './pages/SettingsPage'
import { LoaderIcon } from './components/ui/icons'

export function App() {
  const { state, signInWithGitHub, cancelSignIn, startDemoSession, logout } = useAuth()

  if (state.status === 'loading') {
    return (
      <div className="auth">
        <p className="auth-waiting">
          <LoaderIcon size={16} className="spin" />
          Starting Adamant
        </p>
      </div>
    )
  }

  if (state.status !== 'authenticated') {
    return (
      <LoginView
        key={state.status}
        state={state}
        isDesktop={desktopBridge() !== null}
        onGitHub={() => void signInWithGitHub()}
        onCancel={() => void cancelSignIn()}
        onDemo={startDemoSession}
      />
    )
  }

  // Keyed so switching between demo and a live account starts from clean state.
  return (
    <Workspace
      key={`${state.source}:${state.user.id}`}
      user={state.user}
      source={state.source}
      apiUrl={state.apiUrl}
      onLogout={() => void logout()}
    />
  )
}

interface WorkspaceProps {
  user: AuthUser
  source: DataSource
  apiUrl: string | undefined
  onLogout: () => void
}

function Workspace({ user, source, apiUrl, onLogout }: WorkspaceProps) {
  const client = useMemo(() => {
    const bridge = desktopBridge()
    return source === 'live' && bridge ? createLiveClient(bridge) : createDemoClient()
  }, [source])

  const runsState = useRuns(client)
  const { runs, repositories, metrics, selectedRunId, selectedRun, error, clearError } = runsState

  const [currentView, setCurrentView] = useState<NavView>('dashboard')
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false)
  // Bumped to ask the dashboard to focus its SHA field.
  const [triggerFocusRequest, setTriggerFocusRequest] = useState(0)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setIsCommandPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const openRun = (id: string) => {
    setCurrentView('runs')
    void runsState.selectRun(id)
  }

  // Starting a run needs a commit SHA, so the shortcut opens the form rather
  // than firing a run against a made-up commit.
  const openTriggerForm = () => {
    setCurrentView('dashboard')
    setTriggerFocusRequest((n) => n + 1)
  }

  const startRun = async (repoId: string, sha: string) => {
    const id = await runsState.triggerRun(repoId, sha)
    if (id) setCurrentView('runs')
    return id !== null
  }

  const activeRunsCount = runs.filter((r) => isActiveStatus(r.status)).length

  return (
    <DataContext.Provider value={client}>
      <AntigravityShell
        user={user}
        source={source}
        apiUrl={apiUrl}
        repository={repositories[0] ?? null}
        currentView={currentView}
        onNavigate={setCurrentView}
        onLogout={onLogout}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        onTriggerQuickRepair={openTriggerForm}
        activeRunsCount={activeRunsCount}
        error={error}
        onDismissError={clearError}
      >
        {currentView === 'runs' ? (
          <RunsDiffsPage
            runs={runs}
            repositories={repositories}
            selectedRunId={selectedRunId}
            selectedRun={selectedRun}
            isLoading={runsState.isLoading}
            lastUpdated={runsState.lastUpdated}
            source={source}
            onSelectRun={(id) => void runsState.selectRun(id)}
            onRefresh={() => void runsState.refresh()}
            onRerun={(repoId, sha) => void startRun(repoId, sha)}
          />
        ) : currentView === 'activity' ? (
          <ActivityStreamPage />
        ) : currentView === 'sandboxes' ? (
          <SandboxesPage />
        ) : currentView === 'settings' ? (
          <SettingsPage user={user} apiUrl={apiUrl} onLogout={onLogout} />
        ) : currentView === 'evidence' ? (
          <ActivityStreamPage
            title="Audit log"
            subtitle="Every recorded step of every run, from the audit_events table."
            only="audit"
          />
        ) : (
          <DashboardPage
            runs={runs}
            repositories={repositories}
            metrics={metrics}
            isLoading={runsState.isLoading}
            focusTriggerRequest={triggerFocusRequest}
            onSelectRun={openRun}
            onViewAllRuns={() => setCurrentView('runs')}
            onTriggerRun={startRun}
          />
        )}
      </AntigravityShell>

      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        runs={runs}
        repositories={repositories}
        onSelectRun={openRun}
        onNavigate={setCurrentView}
        onTriggerQuickRepair={openTriggerForm}
      />
    </DataContext.Provider>
  )
}
