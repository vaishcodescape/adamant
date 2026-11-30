// A GitHub repository on the workspace shell, laid out like a local workspace: the rail runs the
// window's height with the same tools (heals in the agent's place, terminals, the browser, the
// clone's changes and files, sharing), its tools open a sidebar beside it, and the work opens as
// tabs in the pane frame. The first tab is the repository itself. Healing runs on its own; the
// bar under the panes says what it is doing and is where a person starts, stops or reviews it.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  Eye,
  FileDiff,
  Gauge,
  ListPlus,
  GitBranch,
  GitPullRequest,
  Globe,
  History,
  LayoutGrid,
  ListTree,
  MessageSquareText,
  MessagesSquare,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Terminal,
  UserPlus,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { SecuritySection } from '@/components/security/security-section'
import { useFixVulnerability, useRepositoryVulnerabilities } from '@/hooks/api/use-security'
import {
  type PerformanceFinding,
  type PerformanceScan,
  type RepositoryActivity,
  type RepositoryHealStatus,
  type RunSummary,
} from '@adamant/desktop-contract'
import { type RunDetail } from '@/types/workbench'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardGroup } from '@/components/ui/hover-card'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { WorkingShimmerText } from '@/components/ui/working-shimmer-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { BrowserPane } from '@/components/browser/browser-pane'
import { BrowsersPanel } from '@/components/browser/browsers-panel'
import { HealModelPicker } from '@/components/home/pickers/heal-model-picker'
import { MergeModePicker } from '@/components/home/pickers/merge-mode-picker'
import { HEAL_STATUS_LABEL } from '@/components/heals/heal-status'
import { HealKindBadge, HealStatusBadge } from '@/components/heals/heal-status-badge'
import { describeHealEvent, describeHealReason } from '@/components/heals/heal-timeline'
import {
  HealLimitStepper,
  healLimitBadge,
  healLimitSummary,
} from '@/components/repositories/heal-limit'
import {
  CommitDetailPane,
  CommitTimeline,
  PullRequestDetailPane,
} from '@/components/repositories/github-panes'
import { HealingPolicy } from '@/components/repositories/healing-policy'
import { MergeConflictsSection } from '@/components/repositories/merge-conflicts-section'
import { RepositoryChatPane } from '@/components/repositories/repository-chat-pane'
import { WorkspaceAgentComposer } from '@/components/workspace/workspace-agent-composer'
import { RepositoryFolderNote } from '@/components/repositories/repository-folder-note'
import { TerminalPane } from '@/components/terminal/terminal-pane'
import { TerminalsPanel } from '@/components/terminal/terminals-panel'
import {
  ChangesPanel,
  ChangesPanelActions,
  ChangesPanelSummary,
  changedFileCount,
} from '@/components/workspace/changes-panel'
import { WorkspaceChangesPane } from '@/components/workspace/changes-pane'
import { WorkspaceFilePane } from '@/components/workspace/file-pane'
import { FilesPanel, FilesPanelActions } from '@/components/workspace/files-panel'
import { type WorkspaceActions } from '@/components/workspace/use-workspace-actions'
import { describeWorkspacePane } from '@/components/workspace/workspace-panels'
import { WorkspaceSharingPanel } from '@/components/workspace/workspace-sharing'
import { PaneCanvas } from '@/components/workspace-shell/pane-canvas'
import { PaneFrame } from '@/components/workspace-shell/pane-frame'
import { PaneLauncher, type PaneLauncherItem } from '@/components/workspace-shell/pane-launcher'
import { ShellRail } from '@/components/workspace-shell/shell-rail'
import { ShellSidebar } from '@/components/workspace-shell/shell-sidebar'
import {
  type PaneCanvasController,
  type PaneDescriptor,
  type PaneOpenerItem,
  type ShellPanel,
} from '@/components/workspace-shell/shell-types'
import { WINDOW_CORNER_RESERVE_CLASS } from '@/components/layout/header/window-corner-actions'
import { useSignedIn } from '@/hooks/api/use-auth-status'
import { usePerformanceScanAction, usePerformanceScanQuery } from '@/hooks/api/use-performance-scan'
import { useScanActivity } from '@/hooks/api/use-scan-activity'
import {
  PerformanceFindingsPlaceholder,
  PerformanceScanHeadline,
  PerformanceScanProgress,
} from '@/components/repositories/performance-scan-progress'
import { browserAvailable, useBrowserTabCreate, useBrowserTabs } from '@/hooks/api/use-browser-tabs'
import {
  useRepositoryPolicy,
  useRepositoryPolicyMutation,
  withPrimaryChoice,
} from '@/hooks/api/use-repository-policy'
import {
  useRepositoriesQuery,
  useRunQuery,
  useRunResumeMutation,
  useRunsQuery,
  useRunStopMutation,
} from '@/hooks/api/use-runs'
import { terminalsAvailable, useTerminalCreate, useTerminals } from '@/hooks/api/use-terminals'
import { useWorkspaceFolderQuery, useWorkspaceStatusQuery } from '@/hooks/api/use-workspace-files'
import { useWorkspacesQuery } from '@/hooks/api/use-workspaces'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import {
  failingBranches,
  repositoryHealth,
  type FailingBranch,
} from '@/lib/github/repository-health'
import { eventLabel } from '@/lib/stages'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { cn } from '@/lib/utils'
import { usePerformanceSettingsStore } from '@/stores/performance/performance-settings-store'
import { queueOf, useMessageQueueStore } from '@/stores/composer/message-queue-store'
import {
  isCheckFixQueued,
  isFixQueued,
  queueCheckFix,
  queuePerformanceFixes,
} from '@/lib/agent/queue-fixes'
import { queuedAgentSelection } from '@/lib/agent/queued-agent-selection'
import { revealLine } from '@/lib/editor/editor-session'
import { bufferKey } from '@/stores/editor/editor-buffers'
import { useKeybindingStore } from '@/stores/settings/keybinding-store'
import { useRepositoryEntry } from '@/stores/heals/heal-directory-store'
import {
  closeOtherPanes,
  closePane,
  closePanesToRight,
  closeSecondaryPaneGroup,
  defaultPaneLayout,
  focusPaneGroup,
  movePane,
  movePaneToOtherGroup,
  openPane,
  paneGroupOf,
  selectPane,
  setPaneSplitRatio,
  splitPane,
  type PaneLayout,
  type SplitDirection,
  type PanePolicy,
} from '@/stores/workspace-view/pane-layout'
import {
  directoryChain,
  parentDirectory,
  workspaceKeyOf,
  type WorkspacePaneId,
} from '@/stores/workspace-view/workspace-panes'
import { useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

/** The rail, in the order a workspace has it, with heals where the agent would be. */
const PANELS = [
  // Commits, checks and pull requests to watch beside the chat; open when the repository opens.
  { id: 'activity', title: 'Activity', icon: History },
  { id: 'heals', title: 'Heals', icon: MessagesSquare },
  { id: 'security', title: 'Security', icon: ShieldAlert },
  { id: 'performance', title: 'Performance', icon: Gauge },
  { id: 'terminals', title: 'Terminals', icon: Terminal },
  { id: 'browsers', title: 'Browser', icon: Globe },
  { id: 'changes', title: 'Changes', icon: GitBranch },
  { id: 'files', title: 'Files', icon: ListTree },
  { id: 'sharing', title: 'Sharing', icon: UserPlus },
] as const

type Panel = (typeof PANELS)[number]['id']
type Check = RepositoryActivity['checks'][number]
type Commit = RepositoryActivity['commits'][number]
type PullRequest = RepositoryActivity['pullRequests'][number]
type Health = ReturnType<typeof repositoryHealth>

/** One tab: the repository itself, or one thing opened from it. */
type RepoPane =
  | 'overview'
  /** The clone's diff, as a workspace shows it. */
  | 'changes'
  | `heal:${string}`
  | `check:${string}`
  | `commit:${string}`
  | `pull:${string}`
  /** A performance finding, by its place in the ranked list of the latest scan. */
  | `perf:${string}`
  | `terminal:${string}`
  | `browser:${string}`
  /** A file in the clone. */
  | `file:${string}`
  /** An empty pane asking what to open in it: what a split or "Open into pane" makes. */
  | `launcher:${string}`
  /** One of the rail's tools, opened as a pane instead of in the sidebar. */
  | `tool:${Panel}`

/** Said when nothing was queued: the fixes already wait in the chat, or its queue is full. */
const QUEUE_FIX_REFUSED =
  'Nothing was queued: those fixes are already waiting, or the queue is full.'

const POLICY: PanePolicy<RepoPane> = {
  anchor: 'overview',
  kindOf: (pane) => pane.split(':')[0] ?? pane,
}

/** The tabs a workspace draws the same way: its diff, terminals, browser tabs and files. */
function isWorkspacePane(pane: RepoPane): pane is RepoPane & WorkspacePaneId {
  return (
    pane === 'changes' ||
    pane.startsWith('terminal:') ||
    pane.startsWith('browser:') ||
    pane.startsWith('file:')
  )
}

const ROW =
  'flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring'

/** Closes tabs of terminals and browser tabs main no longer has. */
function pruneGone(
  layout: PaneLayout<RepoPane>,
  terminals: ReadonlyArray<{ readonly id: string }> | undefined,
  browserTabs: ReadonlyArray<{ readonly id: string }> | undefined,
): PaneLayout<RepoPane> {
  let next = layout
  for (const pane of [...layout.primary.tabs, ...(layout.secondary?.tabs ?? [])]) {
    const gone =
      (pane.startsWith('terminal:') &&
        terminals !== undefined &&
        !terminals.some((terminal) => `terminal:${terminal.id}` === pane)) ||
      (pane.startsWith('browser:') &&
        browserTabs !== undefined &&
        !browserTabs.some((tab) => `browser:${tab.id}` === pane))
    if (gone) next = closePane(next, pane, POLICY)
  }
  return next
}

function firstLine(message: string): string {
  return message.split('\n')[0] ?? message
}

export function RepositorySurface(props: { readonly repoId: string }): ReactNode {
  return <RepositoryWorkspace key={props.repoId} repoId={props.repoId} />
}

function RepositoryWorkspace({ repoId }: { readonly repoId: string }): ReactNode {
  const scopeId = useId()
  const signedIn = useSignedIn()
  const navigate = useNavigate()
  const repositories = useRepositoriesQuery()
  const repository = repositories.data?.find((repo) => repo.id === repoId) ?? null
  const directoryEntry = useRepositoryEntry(repoId)
  const policy = useRepositoryPolicy(repoId)
  const runs = useRunsQuery()
  const heals = useMemo(
    () => (runs.data ?? []).filter((run) => run.repositoryId === repoId),
    [runs.data, repoId],
  )
  const activity = useQuery({
    queryKey: ['repository-activity', repoId],
    queryFn: async (): Promise<RepositoryActivity> => {
      const bridge = desktopBridge()
      if (!bridge) throw new Error('Open the desktop app to read GitHub activity.')
      return bridge.getRepositoryActivity(repoId)
    },
    enabled: signedIn && repository !== null,
    staleTime: 60_000,
    retry: false,
  })
  const health = repositoryHealth(activity.data)
  // The chat fills the canvas; Activity opens beside it so commits and checks stay in view.
  const [panel, setPanel] = useState<Panel | null>('activity')
  const [layout, setLayout] = useState<PaneLayout<RepoPane>>(() => defaultPaneLayout('overview'))
  const title = repository ?? directoryEntry
  const fullName = title ? `${title.owner}/${title.name}` : 'Repository'
  const defaultBranch = title?.defaultBranch ?? null
  const checks = activity.data?.checks ?? []
  const commits = activity.data?.commits ?? []
  const pullRequests = activity.data?.pullRequests ?? []
  const loading = activity.isPending && activity.fetchStatus === 'fetching'
  const terminals = useTerminals()
  const browserTabs = useBrowserTabs()
  const createTerminal = useTerminalCreate()
  const createBrowserTab = useBrowserTabCreate()

  // The clone on this computer, matched by its origin remote. It is what the changes, the file
  // tree and new terminals work in; without one a terminal starts at home.
  const workspaces = useWorkspacesQuery()
  const clone =
    workspaces.data?.find(
      (workspace) => workspace.remote?.toLowerCase() === fullName.toLowerCase(),
    ) ?? null
  const clonePath = clone?.path ?? null
  const cloneKey = clonePath === null ? null : workspaceKeyOf(clonePath)
  // The clone's own chat when there is one, so the folder's workspace tab shares the draft.
  const chatKey = cloneKey ?? `repository:${repoId}`
  const cloneFolder = useWorkspaceFolderQuery(clonePath)
  // What the agent's snapshot cannot show it: which checks are red and which pull requests conflict.
  const promptFacts = useMemo(
    () => ({
      failingChecks: health.openFailures.map((check) => ({
        name: check.name,
        branch: check.branch,
        sha: check.sha,
        url: check.url,
      })),
      conflicts: health.conflicts.map((pr) => `#${String(pr.number)} ${pr.title}`),
    }),
    [health.conflicts, health.openFailures],
  )
  const cloneStatus = useWorkspaceStatusQuery(clonePath)
  const scan = usePerformanceScanQuery(clonePath)
  const startScan = usePerformanceScanAction(clonePath, 'start')
  const cancelScan = usePerformanceScanAction(clonePath, 'cancel')
  const findings = scan.data?.findings ?? []
  const vulnerabilities = useRepositoryVulnerabilities(repoId)

  const open = useCallback((pane: RepoPane) => {
    setLayout((current) => openPane(current, pane, POLICY))
  }, [])
  const controller = useMemo<PaneCanvasController<RepoPane>>(
    () => ({
      select: (group, pane) => setLayout((current) => selectPane(current, group, pane)),
      close: (pane) => setLayout((current) => closePane(current, pane, POLICY)),
      closeOthers: (group, pane) =>
        setLayout((current) => closeOtherPanes(current, group, pane, POLICY)),
      closeToRight: (group, pane) =>
        setLayout((current) => closePanesToRight(current, group, pane, POLICY)),
      split: (pane, direction) =>
        setLayout((current) => splitPane(current, pane, direction, POLICY)),
      moveToOtherGroup: (pane) =>
        setLayout((current) => movePaneToOtherGroup(current, pane, POLICY)),
      move: (pane, group, index) =>
        setLayout((current) => movePane(current, pane, group, index, POLICY)),
      focusGroup: (group) => setLayout((current) => focusPaneGroup(current, group)),
      closeSecondaryGroup: () => setLayout((current) => closeSecondaryPaneGroup(current)),
      setSplitRatio: (ratio) => setLayout((current) => setPaneSplitRatio(current, ratio)),
    }),
    [],
  )

  const launcherCount = useRef(0)
  const newLauncher = (): RepoPane => {
    launcherCount.current += 1
    return `launcher:${String(launcherCount.current)}`
  }
  const openLauncher = (): void => open(newLauncher())
  // The repository tab never moves, so splitting it opens an empty pane in the new half.
  const splitAnchor = (direction: SplitDirection): void => {
    const launcher = newLauncher()
    setLayout((current) =>
      splitPane(openPane(current, launcher, POLICY), launcher, direction, POLICY),
    )
  }
  /** A launcher becomes what was picked in it, in its own group. */
  const replaceLauncher = (launcher: RepoPane, next: RepoPane): void => {
    setLayout((current) => {
      const group = paneGroupOf(current, launcher) ?? 'primary'
      const opened =
        next === 'overview'
          ? selectPane(current, 'primary', 'overview')
          : openPane(focusPaneGroup(current, group), next, POLICY)
      return closePane(opened, launcher, POLICY)
    })
  }

  // Heals start on their own; the person watching can stop one that is queued or running.
  const stopRun = useRunStopMutation()
  const stopHeal = (runId: string): void => stopRun.mutate(runId)
  const newTerminal = (into: RepoPane | null = null): void => {
    if (!terminalsAvailable()) {
      toast.error('Terminals are available in the desktop app.')
      return
    }
    createTerminal.mutate(
      { cwd: clonePath },
      {
        onSuccess: (terminal) =>
          into === null
            ? open(`terminal:${terminal.id}`)
            : replaceLauncher(into, `terminal:${terminal.id}`),
        onError: (failure) => toast.error(failure.message),
      },
    )
  }
  const newBrowserTab = (into: RepoPane | null = null): void => {
    if (!browserAvailable()) {
      toast.error('The browser is available in the desktop app.')
      return
    }
    createBrowserTab.mutate(null, {
      onSuccess: (tab) =>
        into === null ? open(`browser:${tab.id}`) : replaceLauncher(into, `browser:${tab.id}`),
      onError: (failure) => toast.error(failure.message),
    })
  }

  // What the workspace's Changes, Files and Browser panels ask for, landing in this canvas. The
  // tree's open folders and the diff's view are kept under the clone's key, as its workspace
  // keeps them, so the two views of one folder agree.
  const actions: WorkspaceActions = {
    openPane: (pane) => open(pane === 'agent' ? 'overview' : pane),
    newTerminal: () => newTerminal(),
    newBrowserTab: () => newBrowserTab(),
    openTerminal: (terminalId) => open(`terminal:${terminalId}`),
    openBrowserTab: (tabId) => open(`browser:${tabId}`),
    openFile: (path) => {
      const parent = parentDirectory(path)
      if (cloneKey !== null && parent !== null) {
        useWorkspaceViewStore.getState().expandDirectories(cloneKey, directoryChain(parent))
      }
      open(`file:${path}`)
    },
    revealInTree: (directory) => {
      if (cloneKey !== null && directory !== null) {
        useWorkspaceViewStore.getState().expandDirectories(cloneKey, directoryChain(directory))
      }
      setPanel('files')
    },
    openChanges: (scope, path) => {
      if (cloneKey !== null)
        useWorkspaceViewStore.getState().setChangesView(cloneKey, { scope, path })
      open('changes')
    },
    showPanel: (next) => setPanel(next === 'agent' ? 'heals' : next),
    creatingTerminal: createTerminal.isPending,
    creatingBrowserTab: createBrowserTab.isPending,
  }

  const bindings = useKeybindingStore((state) => state.bindings)
  const opener: ReadonlyArray<PaneOpenerItem> = [
    {
      id: 'launcher',
      label: 'Open into pane…',
      icon: LayoutGrid,
      shortcut: null,
      disabledReason: null,
      onSelect: openLauncher,
    },
    {
      id: 'terminal',
      label: 'New terminal',
      icon: Terminal,
      shortcut: bindings['pane.open.terminal'] ?? null,
      disabledReason: createTerminal.isPending ? 'Starting a terminal…' : null,
      onSelect: () => newTerminal(),
    },
    {
      id: 'browser',
      label: 'New browser tab',
      icon: Globe,
      shortcut: bindings['pane.open.browser'] ?? null,
      disabledReason: createBrowserTab.isPending ? 'Opening a tab…' : null,
      onSelect: () => newBrowserTab(),
    },
  ]
  // A terminal or browser tab that ended takes its tab with it. Done while rendering, when
  // main's lists change, so the strip never draws a tab for one that is gone.
  const [prunedFor, setPrunedFor] = useState([terminals.data, browserTabs.data])
  if (terminals.data !== prunedFor[0] || browserTabs.data !== prunedFor[1]) {
    setPrunedFor([terminals.data, browserTabs.data])
    setLayout((current) => pruneGone(current, terminals.data, browserTabs.data))
  }
  const refresh = (): void => {
    void activity.refetch()
    void runs.refetch()
  }

  const watching = heals.filter((run) => ACTIVE.has(run.status) || NEEDS_YOU.has(run.status))
  const counts: Record<Panel, number> = {
    activity: health.openFailures.length + health.conflicts.length,
    heals: watching.length,
    security: (vulnerabilities.data?.findings ?? []).filter(
      (f) => f.status === 'open' || f.status === 'fixing',
    ).length,
    performance: findings.length,
    terminals: (terminals.data ?? []).filter((terminal) => terminal.status === 'running').length,
    browsers: (browserTabs.data ?? []).length,
    changes: cloneStatus.data === undefined ? 0 : changedFileCount(cloneStatus.data),
    files: 0,
    sharing: 0,
  }
  const panels: ReadonlyArray<ShellPanel<Panel>> = PANELS.map((item) => ({
    id: item.id,
    title: item.title,
    icon: item.icon,
    count: counts[item.id],
  }))
  const current = panel === null ? null : (PANELS.find((item) => item.id === panel) ?? null)
  const activePane =
    layout.focused === 'secondary' && layout.secondary !== null
      ? layout.secondary.active
      : layout.primary.active
  const error =
    repositories.error?.message ?? runs.error?.message ?? activity.error?.message ?? null
  const failing = health.openFailures[0]
  const conflict = health.conflicts[0]
  const review = pullRequests.find((pr) => pr.mergeable !== 'CONFLICTING')
  const latest = commits[0]
  const topFinding = findings[0]
  const suggestions = [
    failing
      ? `Fix the failing "${failing.name}" check on ${failing.branch ?? defaultBranch ?? 'the default branch'}`
      : null,
    conflict
      ? `Resolve the merge conflicts in pull request #${String(conflict.number)}: ${conflict.title}`
      : null,
    review ? `Review pull request #${String(review.number)}: ${review.title}` : null,
    topFinding ? `Fix the performance issue: ${topFinding.title}` : null,
    latest ? `Explain what commit ${latest.sha.slice(0, 7)} changed` : null,
    'Summarize how this repository is structured',
  ]
    .filter((suggestion): suggestion is string => suggestion !== null)
    .slice(0, 4)
  const noClone = (layoutKind: 'pane' | 'panel'): ReactNode => (
    <RepositoryFolderNote repositoryId={repoId} fullName={fullName} layout={layoutKind} />
  )

  /** A rail tool's body: in the sidebar, or filling a pane opened from the launcher. */
  const toolBody = (tool: Panel, place: 'pane' | 'panel'): ReactNode => {
    switch (tool) {
      case 'activity':
        return (
          <div className="flex flex-col gap-4 pb-4">
            <AutomaticHealingBar
              repoId={repoId}
              fullName={fullName}
              branch={defaultBranch}
              heals={heals}
              failing={health.openFailures.length}
              failingShas={health.openFailures.map((check) => check.sha)}
              checksKnown={activity.data !== undefined}
              error={stopRun.error?.message ?? null}
              onOpen={open}
              onStop={stopHeal}
            />
            <div className="flex flex-col gap-4 px-2">
              <Overview
                fullName={fullName}
                branch={defaultBranch}
                heals={heals}
                health={health}
                commits={commits}
                pullRequests={pullRequests}
                healing={policy.data}
                loading={loading}
                error={error}
                notices={activity.data?.errors ?? []}
                onOpen={open}
                onShowPanel={setPanel}
                onStop={stopHeal}
                performance={clonePath === null ? null : (scan.data ?? null)}
                repositoryId={repoId}
              />
            </div>
          </div>
        )
      case 'heals':
        return (
          <HealsPanel
            repoId={repoId}
            heals={heals}
            health={health}
            pullRequests={pullRequests}
            defaultBranch={defaultBranch}
            healing={policy.data}
            loading={loading}
            activePane={activePane}
            onOpen={open}
          />
        )
      case 'security':
        return (
          <SecuritySection
            repositoryId={repoId}
            onNavigateHeal={(runId) => open(`heal:${runId}`)}
          />
        )
      case 'performance':
        return clonePath === null ? (
          noClone(place)
        ) : (
          <PerformancePanel
            clonePath={clonePath}
            scan={scan.data}
            error={
              scan.error?.message ?? startScan.error?.message ?? cancelScan.error?.message ?? null
            }
            busy={startScan.isPending || cancelScan.isPending}
            activePane={activePane}
            onStart={() => startScan.mutate()}
            onCancel={() => cancelScan.mutate()}
            onOpen={open}
            onQueueAll={() => {
              if (
                queuePerformanceFixes(
                  chatKey,
                  scan.data?.findings ?? [],
                  scan.data?.baseSha ?? null,
                  queuedAgentSelection(),
                ) > 0
              )
                actions.openPane('agent')
              else toast.error(QUEUE_FIX_REFUSED)
            }}
          />
        )
      case 'terminals':
        return (
          <TerminalsPanel
            cwd={clonePath}
            activeTerminalId={
              activePane.startsWith('terminal:') ? activePane.slice('terminal:'.length) : null
            }
            onOpen={(terminalId) => open(`terminal:${terminalId}`)}
          />
        )
      case 'browsers':
        return (
          <BrowsersPanel
            activeTabId={
              activePane.startsWith('browser:') ? activePane.slice('browser:'.length) : null
            }
            onOpen={(tabId) => open(`browser:${tabId}`)}
          />
        )
      case 'changes':
        return clonePath === null ? (
          noClone(place)
        ) : (
          <ChangesPanel folderPath={clonePath} actions={actions} />
        )
      case 'files':
        return clonePath === null || cloneKey === null ? (
          noClone(place)
        ) : (
          <FilesPanel
            workspaceKey={cloneKey}
            folderPath={clonePath}
            actions={actions}
            searchRef={null}
            activePath={activePane.startsWith('file:') ? activePane.slice('file:'.length) : null}
          />
        )
      case 'sharing':
        return cloneFolder.data ? (
          <WorkspaceSharingPanel folder={cloneFolder.data} />
        ) : (
          noClone(place)
        )
    }
  }

  const launcherItems = (launcher: RepoPane): ReadonlyArray<PaneLauncherItem> => [
    {
      id: 'overview',
      label: 'Agent',
      icon: MessageSquareText,
      keywords: ['overview', fullName],
      onSelect: () => replaceLauncher(launcher, 'overview'),
    },
    ...PANELS.map((item) => ({
      id: item.id,
      label: item.title,
      icon: item.icon,
      keywords:
        item.id === 'changes'
          ? ['diff', 'git']
          : item.id === 'files'
            ? ['file tree', 'tree']
            : item.id === 'heals'
              ? ['runs', 'history', 'status']
              : [],
      onSelect: () => replaceLauncher(launcher, `tool:${item.id}`),
    })),
    {
      id: 'diff',
      label: 'Diff',
      icon: FileDiff,
      keywords: ['changes', 'git diff'],
      onSelect: () => replaceLauncher(launcher, 'changes'),
    },
    {
      id: 'new-terminal',
      label: 'New terminal',
      icon: Terminal,
      keywords: ['shell', 'console'],
      onSelect: () => newTerminal(launcher),
    },
    {
      id: 'new-browser',
      label: 'New browser tab',
      icon: Globe,
      keywords: ['web', 'page'],
      onSelect: () => newBrowserTab(launcher),
    },
  ]

  const describe = (pane: RepoPane): PaneDescriptor => {
    if (pane === 'overview') return { title: 'Agent', icon: MessageSquareText, detail: fullName }
    if (isWorkspacePane(pane)) {
      return describeWorkspacePane(pane, {
        terminals: terminals.data ?? [],
        browserTabs: browserTabs.data ?? [],
      })
    }
    const [kind, id = ''] = pane.split(/:(.*)/s)
    if (kind === 'launcher') return { title: 'New pane', icon: LayoutGrid, detail: null }
    if (kind === 'tool') {
      const tool = PANELS.find((item) => item.id === id)
      return { title: tool?.title ?? 'Tool', icon: tool?.icon ?? LayoutGrid, detail: null }
    }
    if (kind === 'heal') {
      const run = heals.find((item) => item.id === id)
      return { title: `Heal ${(run?.sourceSha ?? id).slice(0, 7)}`, icon: Activity, detail: null }
    }
    if (kind === 'perf') {
      const finding = findings[Number(id)]
      return {
        title: finding?.title ?? 'Performance finding',
        icon: Gauge,
        detail: finding ? `${finding.file}${finding.line ? `:${String(finding.line)}` : ''}` : null,
      }
    }
    if (kind === 'check') {
      const check = checks.find((item) => item.id === id)
      return { title: check?.name ?? 'Check', icon: AlertTriangle, detail: check?.branch ?? null }
    }
    if (kind === 'commit') {
      const commit = commits.find((item) => item.sha === id)
      return {
        title: commit ? firstLine(commit.message) : id.slice(0, 7),
        icon: FileDiff,
        detail: id.slice(0, 8),
      }
    }
    const pr = pullRequests.find((item) => String(item.number) === id)
    return { title: pr ? `#${id} ${pr.title}` : `#${id}`, icon: GitPullRequest, detail: null }
  }

  const renderPane = (pane: RepoPane): ReactNode => {
    const [kind, id = ''] = pane.split(/:(.*)/s)
    // Terminals, browser tabs, files, the diff, launchers and the rail's tools fill their pane;
    // the repository's own pages read as a centred column.
    if (kind === 'terminal') return <TerminalPane terminalId={id} />
    if (kind === 'browser') return <BrowserPane tabId={id} />
    if (kind === 'launcher') return <PaneLauncher testId="repository" items={launcherItems(pane)} />
    if (pane === 'changes') {
      return clonePath === null || cloneKey === null ? (
        noClone('pane')
      ) : (
        <WorkspaceChangesPane workspaceKey={cloneKey} folderPath={clonePath} actions={actions} />
      )
    }
    if (kind === 'file') {
      return clonePath === null ? (
        noClone('pane')
      ) : (
        <WorkspaceFilePane folderPath={clonePath} path={id} onReveal={actions.revealInTree} />
      )
    }
    const tool = kind === 'tool' ? PANELS.find((item) => item.id === id) : undefined
    if (tool !== undefined) {
      return (
        <div className="flex h-full min-h-0 flex-col overflow-y-auto">
          {toolBody(tool.id, 'pane')}
        </div>
      )
    }
    if (pane === 'overview') {
      return (
        <RepositoryChatPane
          fullName={fullName}
          branch={cloneFolder.data?.branch ?? defaultBranch}
          clonePath={clonePath}
          chatKey={chatKey}
          suggestions={suggestions}
          noClone={noClone('panel')}
          onOpenFile={clonePath === null ? undefined : actions.openFile}
        />
      )
    }
    if (signedIn && (kind === 'commit' || kind === 'pull')) {
      const pr = kind === 'pull' ? pullRequests.find((item) => String(item.number) === id) : null
      return (
        <div className="h-full min-h-0 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-6 py-6">
            {kind === 'commit' ? (
              <CommitDetailPane repositoryId={repoId} sha={id} />
            ) : (
              <PullRequestDetailPane
                repositoryId={repoId}
                number={Number(id)}
                onOpenCommit={(sha) => open(`commit:${sha}`)}
                note={
                  pr?.mergeable === 'CONFLICTING'
                    ? conflictNote(pr.mergeable, policy.data?.automatic)
                    : null
                }
              />
            )}
          </div>
        </div>
      )
    }
    return (
      <div className="h-full min-h-0 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-6">
          {kind === 'perf' ? (
            <FindingPane
              finding={findings[Number(id)] ?? null}
              scan={scan.data}
              chatKey={chatKey}
              onOpenFile={
                clonePath === null
                  ? null
                  : (path, line) => {
                      actions.openFile(path)
                      if (line !== null) revealLine(bufferKey(clonePath, path), line)
                    }
              }
              onQueued={() => actions.openPane('agent')}
            />
          ) : kind === 'heal' ? (
            <HealPane
              runId={id}
              onOpenHeal={() => navigateToTabIntent(navigate, healTabIntent(id), undefined)}
              onStop={stopHeal}
            />
          ) : kind === 'check' ? (
            <CheckPane
              check={checks.find((item) => item.id === id) ?? null}
              heals={heals}
              healing={policy.data}
              defaultBranch={defaultBranch}
              chatKey={clonePath === null ? null : chatKey}
              onOpen={open}
              onQueued={() => actions.openPane('agent')}
            />
          ) : kind === 'commit' ? (
            <CommitPane commit={commits.find((item) => item.sha === id) ?? null} />
          ) : (
            <PullPane
              pr={pullRequests.find((item) => String(item.number) === id) ?? null}
              healing={policy.data}
            />
          )}
        </div>
      </div>
    )
  }

  // Lists that live in main draw their own header; the tree lays out its own search and scroller.
  const ownHeader = panel === 'terminals' || panel === 'browsers'
  const sidebarActions =
    clonePath === null ? null : panel === 'changes' ? (
      <ChangesPanelActions folderPath={clonePath} actions={actions} />
    ) : panel === 'files' ? (
      <FilesPanelActions folderPath={clonePath} />
    ) : null

  return (
    <div
      className="canvas-token-scope flex h-full min-h-0 w-full flex-1 overflow-hidden bg-canvas text-canvas-foreground"
      data-testid="repository-workspace"
    >
      <PerformanceAutoScan clonePath={clonePath} scan={scan.data} onStart={startScan.mutate} />
      <ShellRail
        scopeId={scopeId}
        testId="repository"
        label="Repository tools"
        surface="repository"
        panels={panels}
        activePanel={panel}
        onSelect={(next) => setPanel((shown) => (shown === next ? null : next))}
        dividesSidebar={panel !== null}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          className={cn(
            'flex h-11 shrink-0 items-center justify-end gap-1 pl-4',
            WINDOW_CORNER_RESERVE_CLASS,
          )}
        >
          {title ? (
            <TooltipWrapper label="Open on GitHub" side="bottom" sideOffset={4} align="end">
              <Button asChild variant="ghost" size="icon-sm" aria-label="Open on GitHub">
                <a href={`https://github.com/${fullName}`} target="_blank" rel="noreferrer">
                  <ExternalLink className="size-4" />
                </a>
              </Button>
            </TooltipWrapper>
          ) : null}
          <TooltipWrapper label="Refresh" side="bottom" sideOffset={4} align="end">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Refresh repository"
              onClick={refresh}
            >
              <RefreshCw className={cn('size-4', activity.isFetching && 'animate-spin')} />
            </Button>
          </TooltipWrapper>
        </header>
        <div className="flex min-h-0 min-w-0 flex-1">
          {panel === null || current === null ? null : (
            <ShellSidebar
              scopeId={scopeId}
              testId="repository"
              panel={panel}
              title={current.title}
              icon={current.icon}
              summary={
                panel === 'changes' && clonePath !== null ? (
                  <ChangesPanelSummary folderPath={clonePath} />
                ) : counts[panel] > 0 ? (
                  <span className="text-ui-xs text-muted-foreground tabular-nums">
                    {counts[panel]}
                  </span>
                ) : null
              }
              actions={sidebarActions}
              scrolls={panel !== 'files' && !ownHeader}
              header={!ownHeader}
            >
              {toolBody(panel, 'panel')}
            </ShellSidebar>
          )}
          <PaneFrame>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="min-h-0 flex-1">
                <PaneCanvas
                  scopeId={scopeId}
                  testId="repository"
                  layout={layout}
                  policy={POLICY}
                  describe={describe}
                  renderPane={renderPane}
                  controller={controller}
                  opener={opener}
                  splitAnchor={splitAnchor}
                  splitBlockedReason="Open a heal, a terminal or a file to split it off"
                />
              </div>
              <WorkspaceAgentComposer
                workspaceKey={chatKey}
                folderPath={clonePath}
                onOpenChange={actions.openChanges}
                onSent={() => actions.openPane('agent')}
                branch={cloneFolder.data?.branch ?? defaultBranch}
                facts={promptFacts}
              />
            </div>
          </PaneFrame>
        </div>
      </div>
    </div>
  )
}

const ACTIVE: ReadonlySet<RunSummary['status']> = new Set(['queued', 'running', 'publishing'])
const NEEDS_YOU: ReadonlySet<RunSummary['status']> = new Set(['awaiting_hitl', 'changes_requested'])
const STOPPABLE: ReadonlySet<RunSummary['status']> = new Set(['queued', 'running'])
/** Heals that ended without a result and can be picked up again. */
const RESUMABLE: ReadonlySet<RunSummary['status']> = new Set(['aborted', 'failed'])

/** The heal that is taking care of a commit, newest first, when there is one. */
function healFor(heals: readonly RunSummary[], sha: string): RunSummary | null {
  return heals.find((run) => run.sourceSha === sha) ?? null
}

/**
 * Where a person supervises healing. Nothing here starts a heal: failed checks on the default
 * branch are picked up by the worker. This says what it is doing, and starts or stops the
 * workflow, chooses its model and whether a passing fix merges or waits for review.
 */
function AutomaticHealingBar(props: {
  readonly repoId: string
  readonly fullName: string
  readonly branch: string | null
  readonly heals: readonly RunSummary[]
  readonly failing: number
  /** The commits whose newest check is red. A heal for any other commit has nothing left to fix. */
  readonly failingShas: readonly string[]
  /** False until the checks have loaded: no failures yet is not the same as a green CI. */
  readonly checksKnown: boolean
  readonly error: string | null
  readonly onOpen: (pane: RepoPane) => void
  readonly onStop: (runId: string) => void
}): ReactNode {
  const policy = useRepositoryPolicy(props.repoId)
  const save = useRepositoryPolicyMutation(props.repoId)
  const resume = useRunResumeMutation()
  const settings = policy.data
  const on = settings?.automatic === true
  const limited = settings !== undefined && on ? healLimitSummary(settings).reached : null
  const editable = settings !== undefined && settings.canManage && !save.isPending
  const active = props.heals.filter((run) => ACTIVE.has(run.status))
  const waiting = props.heals.filter((run) => NEEDS_YOU.has(run.status))
  const current = active[0] ?? null
  // The newest heal that ended without a result, if its commit is still red: it carries on from
  // where it was. One whose commit has gone green has nothing left to fix and is skipped.
  const resumable =
    current !== null || waiting.length > 0
      ? null
      : (props.heals
          .filter((run) => RESUMABLE.has(run.status) && props.failingShas.includes(run.sourceSha))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null)
  // Nothing to heal while CI is green, unless a heal is still running or waiting on review.
  const green =
    props.checksKnown && props.failing === 0 && active.length === 0 && waiting.length === 0
  const branch = props.branch ?? 'the default branch'
  // The heal the details are about: the running one, else the one waiting, else the last one.
  const focus = current ?? waiting[0] ?? props.heals[0] ?? null
  const focusDetail = useRunQuery(focus?.id ?? null)
  const lastEvent = focusDetail.data?.auditEvents.at(-1)
  const detail =
    focus === null
      ? null
      : `${focus === current ? 'Now' : 'Last heal'} · ${focus.sourceSha.slice(0, 7)} · ${
          lastEvent ? eventLabel(lastEvent.eventType) : HEAL_STATUS_LABEL[focus.status]
        }${lastEvent && eventReason(lastEvent.payload) ? `: ${eventReason(lastEvent.payload)}` : ''} · ${dateLabel(
          lastEvent?.createdAt ?? focus.updatedAt,
        )}`

  let tone: 'live' | 'busy' | 'review' | 'off' = 'live'
  let status: string
  if (settings === undefined) {
    tone = 'off'
    status = policy.isError
      ? `Automatic healing settings could not be read. ${bridgeMessage(policy.error, '')}`.trim()
      : 'Reading automatic healing…'
  } else if (waiting.length > 0) {
    tone = 'review'
    status = `${waiting.length} ${waiting.length === 1 ? 'heal is' : 'heals are'} waiting for your review`
  } else if (current !== null) {
    tone = 'busy'
    status = `Healing ${current.sourceSha.slice(0, 7)} · ${current.status}`
  } else if (!on) {
    tone = 'off'
    status =
      props.failing > 0
        ? `Stopped. ${props.failing} failing ${props.failing === 1 ? 'check is' : 'checks are'} not being healed.`
        : `Stopped. Failed checks on ${branch} are not healed.`
  } else if (limited !== null) {
    tone = 'review'
    status =
      props.failing > 0
        ? `${limited}. ${props.failing} failing ${props.failing === 1 ? 'check is' : 'checks are'} not being healed.`
        : `${limited}.`
  } else {
    status = `Watching ${branch}. A failed check starts a heal on its own.`
  }

  return (
    <div className="shrink-0 px-3 pt-2 pb-2" data-testid="repository-healing-bar">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-canvas px-3 py-2.5 shadow-sm">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                'size-2 shrink-0 rounded-full',
                tone === 'live' && 'bg-success',
                tone === 'busy' && 'animate-pulse bg-info',
                tone === 'review' && 'bg-warning',
                tone === 'off' && 'bg-muted-foreground/50',
              )}
            />
            <p role="status" className="min-w-0 flex-1 truncate text-ui-sm" title={status}>
              {status}
            </p>
            {waiting[0] ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => props.onOpen(`heal:${waiting[0]?.id ?? ''}`)}
              >
                Review
              </Button>
            ) : null}
            {resumable !== null && on ? (
              <Button
                size="xs"
                variant="outline"
                disabled={resume.isPending}
                onClick={() => resume.mutate(resumable.id)}
              >
                <Play />
                {resumable.status === 'aborted' ? 'Resume heal' : 'Try again'}
              </Button>
            ) : null}
            {current !== null && STOPPABLE.has(current.status) ? (
              <Button size="xs" variant="ghost" onClick={() => props.onStop(current.id)}>
                <Square />
                Stop heal
              </Button>
            ) : null}
          </div>
          {focus !== null && detail !== null ? (
            <button
              type="button"
              className="-mt-1 min-w-0 truncate rounded-sm pl-4 text-left text-ui-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              title={detail}
              onClick={() => props.onOpen(`heal:${focus.id}`)}
            >
              {detail}
            </button>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {settings ? (
                <HealModelPicker
                  disabled={!editable}
                  value={settings.modelSettings}
                  onChange={(choice) =>
                    save.mutate({
                      ...settings,
                      modelSettings: withPrimaryChoice(settings.modelSettings, choice),
                    })
                  }
                />
              ) : null}
              {settings ? (
                <TooltipWrapper
                  label={`${healLimitSummary(settings).usage}. New repositories start with healing on.`}
                  side="top"
                  sideOffset={4}
                  align="start"
                >
                  <span>
                    <HealLimitStepper
                      value={settings.maxHealsPerDay}
                      disabled={!editable}
                      onChange={(maxHealsPerDay) => save.mutate({ ...settings, maxHealsPerDay })}
                    />
                  </span>
                </TooltipWrapper>
              ) : null}
              <MergeModePicker disabled={false} />
            </div>
            <Button
              size="sm"
              variant={on ? 'outline' : 'default'}
              disabled={!editable || green}
              title={green ? 'CI is green, so there is nothing to heal.' : undefined}
              data-testid="repository-healing-toggle"
              onClick={() => {
                if (!settings) return
                save.mutate({ ...settings, automatic: !on })
                // Stopping pauses the heal that is running; starting picks it back up.
                if (on && current !== null && STOPPABLE.has(current.status)) {
                  props.onStop(current.id)
                } else if (!on && resumable !== null) {
                  resume.mutate(resumable.id)
                }
              }}
            >
              {on ? <Pause /> : <Play />}
              {on ? 'Stop healing' : 'Start healing'}
            </Button>
          </div>
        </div>
        {save.error || resume.error || props.error ? (
          <p role="alert" className="px-1 text-ui-xs text-destructive">
            {save.error
              ? bridgeMessage(save.error, 'The change was not saved.')
              : resume.error
                ? bridgeMessage(resume.error, 'The heal could not be resumed.')
                : props.error}
          </p>
        ) : null}
        <div className="flex min-w-0 items-center justify-between gap-3 px-1 text-ui-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <GitBranch className="size-3.5 shrink-0" />
            <span className="truncate">{props.fullName}</span>
            {props.branch ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate font-mono">{props.branch}</span>
              </>
            ) : null}
          </span>
          <span className="shrink-0">
            {settings === undefined
              ? null
              : on
                ? 'Automatic healing on'
                : 'Automatic healing stopped'}
          </span>
        </div>
      </div>
    </div>
  )
}

/** The repository tab: what needs attention first, then what happened recently. */
function Overview(props: {
  readonly fullName: string
  readonly branch: string | null
  readonly heals: readonly RunSummary[]
  readonly health: Health
  readonly commits: readonly Commit[]
  readonly pullRequests: readonly PullRequest[]
  readonly healing: RepositoryHealStatus | undefined
  readonly loading: boolean
  readonly error: string | null
  readonly notices: readonly string[]
  readonly onOpen: (pane: RepoPane) => void
  readonly onShowPanel: (panel: Panel) => void
  readonly onStop: (runId: string) => void
  /** The latest scan of the clone; null without a clone. */
  readonly performance: PerformanceScan | null
  readonly repositoryId: string
}): ReactNode {
  const vulnerabilities = useRepositoryVulnerabilities(props.repositoryId)
  const fixVulnerability = useFixVulnerability(props.repositoryId)
  const { health } = props
  const failedBranches = failingBranches(health.openFailures, props.branch)
  const waiting = props.heals.filter((run) => NEEDS_YOU.has(run.status))
  // Conflicts have their own section below, with the agent's progress on each.
  const attention = health.openFailures.length
  const summary = [
    `${props.heals.length} ${props.heals.length === 1 ? 'heal' : 'heals'}`,
    `${health.openFailures.length} failing ${health.openFailures.length === 1 ? 'check' : 'checks'}`,
    `${health.conflicts.length} ${health.conflicts.length === 1 ? 'pull request' : 'pull requests'} with conflicts`,
  ].join(' · ')
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-ui-lg font-medium text-foreground">{props.fullName}</h1>
        <p className="text-ui-sm text-muted-foreground">
          {props.branch ? <span className="font-mono">{props.branch}</span> : null}
          {props.branch ? ' · ' : null}
          {summary}
        </p>
      </div>
      {props.error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {props.error}
        </p>
      ) : null}
      {props.notices.map((notice) => (
        <p key={notice} role="alert" className="text-ui-xs text-destructive">
          {notice}
        </p>
      ))}
      {props.loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-2/3" />
        </div>
      ) : null}

      <Section title="Waiting for you" empty={null} count={waiting.length} onShowAll={null}>
        {waiting.map((run) => (
          <FeedRow
            key={run.id}
            icon={Eye}
            tone="review"
            title={`Heal ${run.sourceSha.slice(0, 7)}`}
            meta={
              run.status === 'changes_requested'
                ? 'Changes requested'
                : 'Fix passed the sandbox. Review the pull request to merge or close it'
            }
            onOpen={() => props.onOpen(`heal:${run.id}`)}
            action={run.prUrl ? <GitHubLink url={run.prUrl} label="Review PR" /> : null}
          />
        ))}
      </Section>

      <Section
        title="Needs attention"
        empty={
          props.loading
            ? null
            : props.healing?.automatic === false
              ? 'Nothing failing. Automatic healing is stopped for this repository.'
              : 'Nothing failing. Failed checks on the default branch are healed automatically.'
        }
        count={attention}
        onShowAll={null}
      >
        {health.openFailures.slice(0, 5).map((check) => (
          <FeedRow
            key={check.id}
            icon={AlertTriangle}
            tone="danger"
            title={check.name}
            meta={`${check.branch ?? 'unknown branch'} · ${check.sha.slice(0, 7)}`}
            onOpen={() => props.onOpen(`check:${check.id}`)}
            action={
              <HealProgress
                run={healFor(props.heals, check.sha)}
                healing={props.healing}
                branch={check.branch}
                defaultBranch={props.branch}
                onOpen={props.onOpen}
              />
            }
          />
        ))}
      </Section>

      <MergeConflictsSection
        repositoryId={props.repositoryId}
        pullRequests={health.conflicts}
        heals={props.heals}
        healing={props.healing}
        onOpenPull={(prNumber) => props.onOpen(`pull:${String(prNumber)}`)}
        onOpenHeal={(runId) => props.onOpen(`heal:${runId}`)}
      />

      <Section title="Failing branches" empty={null} count={failedBranches.length} onShowAll={null}>
        {failedBranches.map((entry) => (
          <FeedRow
            key={entry.branch ?? ''}
            icon={GitBranch}
            tone="danger"
            title={entry.branch ?? 'Unknown branch'}
            meta={branchFailureMeta(entry, props.branch)}
            onOpen={() => props.onOpen(`check:${entry.checks[0]?.id ?? ''}`)}
            action={null}
          />
        ))}
      </Section>

      {props.performance === null ? null : (
        <Section
          title="Performance"
          empty={
            props.performance.state === 'running'
              ? 'Scanning the code for performance problems…'
              : props.performance.state === 'succeeded'
                ? 'The last scan found no performance problems.'
                : props.performance.state === 'failed'
                  ? (props.performance.error ?? 'The performance scan failed.')
                  : props.performance.state === 'cancelled'
                    ? 'The performance scan was cancelled.'
                    : 'Not scanned yet.'
          }
          count={props.performance.findings.length}
          onShowAll={
            props.performance.findings.length > 5 ? () => props.onShowPanel('performance') : null
          }
        >
          {props.performance.findings.slice(0, 5).map((finding, index) => (
            <FeedRow
              key={`${finding.file}:${String(finding.line)}:${finding.title}`}
              icon={Gauge}
              tone={
                finding.impact === 'critical' || finding.impact === 'high' ? 'danger' : 'default'
              }
              title={finding.title}
              meta={`${IMPACT_LABEL[finding.impact]} · ${finding.file}${finding.line ? `:${String(finding.line)}` : ''}`}
              onOpen={() => props.onOpen(`perf:${String(index)}`)}
              action={null}
            />
          ))}
        </Section>
      )}

      <Section
        title="Security"
        empty={
          vulnerabilities.data?.scan?.status === 'queued' ||
          vulnerabilities.data?.scan?.status === 'running'
            ? 'Scanning…'
            : vulnerabilities.data?.scan?.status === 'complete' && !vulnerabilities.data.scan.error
              ? 'This repository was scanned and nothing was stored.'
              : (vulnerabilities.data?.scan?.error ?? 'The security scan has not finished.')
        }
        count={
          (vulnerabilities.data?.findings ?? []).filter(
            (f) => f.status === 'open' || f.status === 'fixing' || f.status === 'reproduced',
          ).length
        }
        onShowAll={
          (vulnerabilities.data?.findings.length ?? 0) > 5
            ? () => props.onShowPanel('security')
            : null
        }
      >
        {(vulnerabilities.data?.findings ?? [])
          .filter((f) => f.status === 'open' || f.status === 'fixing' || f.status === 'reproduced')
          .slice(0, 5)
          .map((finding) => (
            <FeedRow
              key={finding.id}
              icon={ShieldAlert}
              tone={
                finding.severity === 'critical' || finding.severity === 'high'
                  ? 'danger'
                  : 'default'
              }
              title={`${finding.packageName} ${finding.installedVersion}${finding.fixedVersion ? ` → ${finding.fixedVersion}` : ''}`}
              meta={`${finding.severity.toUpperCase()} · ${finding.advisoryId}`}
              onOpen={() => {
                if (finding.runId) props.onOpen(`heal:${finding.runId}`)
                else props.onShowPanel('security')
              }}
              action={
                finding.status === 'fixing' && finding.runId ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => props.onOpen(`heal:${finding.runId}`)}
                  >
                    View Heal
                  </Button>
                ) : (finding.status === 'open' || finding.status === 'reproduced') &&
                  (finding.cweId || finding.fixedVersion) ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={fixVulnerability.isPending}
                    onClick={(e) => {
                      e.stopPropagation()
                      fixVulnerability.mutate(finding.id, {
                        onSuccess: (res) => {
                          toast.success(`Heal queued to bump ${finding.packageName}`, {
                            action: {
                              label: 'View Heal',
                              onClick: () => props.onOpen(`heal:${res.runId}`),
                            },
                          })
                        },
                        onError: (err) => {
                          toast.error(`Could not start fix: ${err.message}`)
                        },
                      })
                    }}
                  >
                    Fix
                  </Button>
                ) : null
              }
            />
          ))}
      </Section>

      <Section
        title="Heals"
        empty="No heals yet."
        count={props.heals.length}
        onShowAll={props.heals.length > 5 ? () => props.onShowPanel('heals') : null}
      >
        {props.heals.slice(0, 5).map((run) => (
          <FeedRow
            key={run.id}
            icon={Activity}
            tone="default"
            title={`Heal ${run.sourceSha.slice(0, 7)}`}
            meta={HEAL_STATUS_LABEL[run.status]}
            onOpen={() => props.onOpen(`heal:${run.id}`)}
            action={
              STOPPABLE.has(run.status) ? (
                <Button size="xs" variant="ghost" onClick={() => props.onStop(run.id)}>
                  <Square />
                  Stop
                </Button>
              ) : null
            }
          />
        ))}
      </Section>

      <Section
        title="Recent commits"
        empty={props.loading ? null : 'No commits read yet.'}
        count={props.commits.length}
        onShowAll={null}
      >
        <div className="px-1 pt-1">
          <CommitTimeline
            commits={props.commits.slice(0, 10).map((commit) => ({
              sha: commit.sha,
              subject: firstLine(commit.message),
              author: commit.author,
              date: commit.date,
            }))}
            order="newest"
            onOpen={(sha) => props.onOpen(`commit:${sha}`)}
          />
        </div>
      </Section>

      <Section
        title="Open pull requests"
        empty={props.loading ? null : 'No open pull requests.'}
        count={props.pullRequests.length}
        onShowAll={props.pullRequests.length > 5 ? () => props.onShowPanel('heals') : null}
      >
        {props.pullRequests.slice(0, 5).map((pr) => (
          <FeedRow
            key={pr.number}
            icon={GitPullRequest}
            tone={pr.mergeable === 'CONFLICTING' ? 'danger' : 'default'}
            title={`#${String(pr.number)} ${pr.title}`}
            meta={`${pr.headBranch} → ${pr.baseBranch} · ${mergeLabel(pr.mergeable)}`}
            onOpen={() => props.onOpen(`pull:${String(pr.number)}`)}
            action={null}
          />
        ))}
      </Section>
    </>
  )
}

/** What a failing branch's row says: how many checks fail and whether the worker heals it. */
function branchFailureMeta(entry: FailingBranch, defaultBranch: string | null): string {
  const count = `${entry.checks.length} failing ${entry.checks.length === 1 ? 'check' : 'checks'}`
  if (defaultBranch === null || entry.branch === null) return count
  return `${count} · ${entry.branch === defaultBranch ? 'Default branch, healed automatically' : 'Not healed, only the default branch is'}`
}

function Section(props: {
  readonly title: string
  readonly count: number
  /** Said when the section has no rows; null while there is nothing to say yet. */
  readonly empty: string | null
  readonly onShowAll: (() => void) | null
  readonly children: ReactNode
}): ReactNode {
  if (props.count === 0 && props.empty === null) return null
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-2">
        <h2 className="text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
          {props.title}
        </h2>
        {props.onShowAll ? (
          <Button size="xs" variant="ghost" onClick={props.onShowAll}>
            Show all
          </Button>
        ) : null}
      </div>
      {props.count === 0 ? (
        props.empty === null ? null : (
          <p className="px-2 py-1 text-ui-sm text-muted-foreground">{props.empty}</p>
        )
      ) : (
        <div className="flex flex-col gap-0.5">{props.children}</div>
      )}
    </section>
  )
}

function FeedRow(props: {
  readonly icon: LucideIcon
  readonly tone: 'default' | 'danger' | 'review'
  readonly title: string
  readonly meta: string
  readonly onOpen: () => void
  readonly action: ReactNode
}): ReactNode {
  const Icon = props.icon
  return (
    <div className="group flex min-w-0 items-center gap-2 rounded-md hover:bg-foreground/5">
      <button type="button" onClick={props.onOpen} className={cn(ROW, 'hover:bg-transparent')}>
        <Icon
          className={cn(
            'size-3.5 shrink-0',
            props.tone === 'danger'
              ? 'text-destructive'
              : props.tone === 'review'
                ? 'text-warning'
                : 'text-muted-foreground',
          )}
        />
        <span className="min-w-0 flex-1 truncate">{props.title}</span>
        <span className="shrink-0 truncate text-ui-xs text-muted-foreground">{props.meta}</span>
      </button>
      {props.action === null ? null : <span className="shrink-0 pr-1">{props.action}</span>}
    </div>
  )
}

/**
 * Heal status and history, in the agent's place on the rail: what is waiting for the person
 * watching, what is running, the failed checks and what the healer is doing about each, pull
 * requests to watch for conflicts, every heal so far, and the repository's healing settings.
 */
function HealsPanel(props: {
  readonly repoId: string
  readonly heals: readonly RunSummary[]
  readonly health: Health
  readonly pullRequests: readonly PullRequest[]
  readonly defaultBranch: string | null
  readonly healing: RepositoryHealStatus | undefined
  readonly loading: boolean
  readonly activePane: RepoPane
  readonly onOpen: (pane: RepoPane) => void
}): ReactNode {
  const waiting = props.heals.filter((run) => NEEDS_YOU.has(run.status))
  const running = props.heals.filter((run) => ACTIVE.has(run.status))
  const healRow = (run: RunSummary): ReactNode => (
    <ToolRow
      key={run.id}
      title={`Heal ${run.sourceSha.slice(0, 7)}`}
      meta={HEAL_STATUS_LABEL[run.status]}
      selected={props.activePane === `heal:${run.id}`}
      previewTitle={`Heal ${run.sourceSha.slice(0, 8)}`}
      previewLines={[HEAL_STATUS_LABEL[run.status], `Started ${dateLabel(run.createdAt)}`]}
      onSelect={() => props.onOpen(`heal:${run.id}`)}
    />
  )
  const checkRow = (check: Check): ReactNode => {
    const run = healFor(props.heals, check.sha)
    const offBranch =
      props.defaultBranch !== null && check.branch !== null && check.branch !== props.defaultBranch
    const state =
      run !== null
        ? HEAL_STATUS_LABEL[run.status]
        : offBranch
          ? 'Not on default branch'
          : props.healing?.automatic === false
            ? 'Healing stopped'
            : healLimitBadge(props.healing) !== null
              ? 'Daily limit reached'
              : 'Heal starts next check'
    return (
      <ToolRow
        key={check.id}
        title={check.name}
        meta={state}
        selected={props.activePane === `check:${check.id}`}
        previewTitle={check.name}
        previewLines={[
          `${check.branch ?? 'unknown branch'} · ${check.conclusion ?? check.status}`,
          `${check.sha.slice(0, 8)} · ${state}`,
        ]}
        onSelect={() => props.onOpen(`check:${check.id}`)}
      />
    )
  }
  return (
    <HoverCardGroup>
      <div className="flex flex-col gap-3 pb-3">
        {props.loading ? <Skeleton className="mx-2 h-8 w-[calc(100%-1rem)]" /> : null}
        <PanelGroup title="Waiting for you" rows={waiting.map(healRow)} empty={null} />
        <PanelGroup title="In progress" rows={running.map(healRow)} empty={null} />
        <PanelGroup
          title="Failing checks"
          rows={props.health.openFailures.map(checkRow)}
          empty={props.loading ? null : 'Nothing failing.'}
        />
        <PanelGroup
          title="Failing branches"
          rows={failingBranches(props.health.openFailures, props.defaultBranch).map((entry) => (
            <ToolRow
              key={entry.branch ?? ''}
              title={entry.branch ?? 'Unknown branch'}
              meta={branchFailureMeta(entry, props.defaultBranch)}
              selected={props.activePane === `check:${entry.checks[0]?.id ?? ''}`}
              previewTitle={entry.branch ?? 'Unknown branch'}
              previewLines={entry.checks.slice(0, 4).map((check) => check.name)}
              onSelect={() => props.onOpen(`check:${entry.checks[0]?.id ?? ''}`)}
            />
          ))}
          empty={null}
        />
        <PanelGroup
          title="Performance checks"
          rows={props.health.performance.map(checkRow)}
          empty={null}
        />
        <PanelGroup
          title="Pull requests"
          rows={props.pullRequests.map((pr) => (
            <ToolRow
              key={pr.number}
              title={`#${String(pr.number)} ${pr.title}`}
              meta={pr.mergeable === 'CONFLICTING' ? 'Conflict' : pr.headBranch}
              selected={props.activePane === `pull:${String(pr.number)}`}
              previewTitle={`#${String(pr.number)} ${pr.title}`}
              previewLines={[`${pr.headBranch} → ${pr.baseBranch}`, mergeLabel(pr.mergeable)]}
              onSelect={() => props.onOpen(`pull:${String(pr.number)}`)}
            />
          ))}
          empty={null}
        />
        <PanelGroup
          title="History"
          rows={props.heals.map(healRow)}
          empty="No heals yet. A failed check on the default branch starts one."
        />
        <div className="flex flex-col gap-2 border-t border-border/60 px-2 pt-3">
          <HealingPolicy repositoryId={props.repoId} />
        </div>
      </div>
    </HoverCardGroup>
  )
}

function PanelGroup(props: {
  readonly title: string
  readonly rows: ReadonlyArray<ReactNode>
  /** Said when there are no rows; null leaves the group out. */
  readonly empty: string | null
}): ReactNode {
  if (props.rows.length === 0 && props.empty === null) return null
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="px-2 pb-0.5 text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
        {props.title}
      </h3>
      {props.rows.length > 0 ? (
        props.rows
      ) : (
        <p className="px-2 py-1 text-ui-xs text-muted-foreground">{props.empty}</p>
      )}
    </section>
  )
}

function ToolRow(props: {
  readonly title: string
  readonly meta: string
  readonly selected: boolean
  readonly previewTitle: string
  readonly previewLines: readonly string[]
  readonly onSelect: () => void
}): ReactNode {
  return (
    <HoverCard
      trigger={
        <button
          type="button"
          onClick={props.onSelect}
          className={cn(ROW, props.selected && 'bg-foreground/8')}
        >
          <span className="min-w-0 flex-1 truncate">{props.title}</span>
          <span className="shrink-0 font-mono text-ui-xs text-muted-foreground">{props.meta}</span>
        </button>
      }
      content={
        <div className="flex flex-col gap-1">
          <p className="text-ui-sm font-medium">{props.previewTitle}</p>
          {props.previewLines.map((line) => (
            <p key={line} className="text-ui-xs text-muted-foreground">
              {line}
            </p>
          ))}
        </div>
      }
      appearance="preview"
      semantics={{ role: 'dialog', label: props.previewTitle }}
      side="right"
      align="start"
      sideOffset={8}
      enabled
      open={null}
      onOpenChange={null}
      testId={null}
      className="w-[min(90vw,18rem)] p-3"
    />
  )
}

function GitHubLink(props: { readonly url: string; readonly label?: string }): ReactNode {
  return (
    <Button asChild size="xs" variant="outline">
      <a href={props.url} target="_blank" rel="noreferrer">
        <ExternalLink />
        {props.label ?? 'Open on GitHub'}
      </a>
    </Button>
  )
}

/** What the automatic healer is doing about one failed commit. */
function HealProgress(props: {
  readonly run: RunSummary | null
  readonly healing: RepositoryHealStatus | undefined
  /** The failed check's branch, and the one branch the worker heals on its own. */
  readonly branch: string | null
  readonly defaultBranch: string | null
  readonly onOpen: (pane: RepoPane) => void
}): ReactNode {
  const { run } = props
  if (run !== null) {
    return (
      <button
        type="button"
        className="inline-flex items-center gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => props.onOpen(`heal:${run.id}`)}
      >
        <HealKindBadge kind={run.kind} className={undefined} />
        <HealStatusBadge status={run.status} className={undefined} />
      </button>
    )
  }
  const offBranch =
    props.defaultBranch !== null && props.branch !== null && props.branch !== props.defaultBranch
  return (
    <span className="text-ui-xs text-muted-foreground">
      {offBranch
        ? `Not healed: only ${props.defaultBranch ?? 'the default branch'} is healed`
        : props.healing?.automatic === false
          ? 'Not healed: healing is stopped'
          : (healLimitBadge(props.healing) ?? 'Heal starts on the next check')}
    </span>
  )
}

function HealPane(props: {
  readonly runId: string
  readonly onOpenHeal: () => void
  readonly onStop: (runId: string) => void
}): ReactNode {
  const detail = useRunQuery(props.runId)
  const data: RunDetail | undefined = detail.data
  if (detail.isError) {
    return (
      <p role="alert" className="text-ui-sm text-destructive">
        {detail.error.message}
      </p>
    )
  }
  if (data === undefined)
    return <p className="text-ui-sm text-muted-foreground">Loading this heal…</p>
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-ui-lg font-medium">Heal {data.run.sourceSha.slice(0, 7)}</h1>
        <HealKindBadge kind={data.run.kind} className={undefined} />
        <HealStatusBadge status={data.run.status} className={undefined} />
        <Button variant="outline" size="xs" onClick={props.onOpenHeal}>
          Open heal
        </Button>
        {data.prPublication ? (
          <GitHubLink
            url={data.prPublication.url}
            label={NEEDS_YOU.has(data.run.status) ? 'Review PR' : 'Open PR'}
          />
        ) : null}
        {STOPPABLE.has(data.run.status) ? (
          <Button variant="ghost" size="xs" onClick={() => props.onStop(data.run.id)}>
            <Square />
            Stop heal
          </Button>
        ) : null}
      </div>
      {NEEDS_YOU.has(data.run.status) ? (
        <p className="text-ui-sm text-muted-foreground">
          The fix passed the sandbox and is waiting for you. Merge the pull request to accept it, or
          close it to turn it down; the heal follows what you do on GitHub.
        </p>
      ) : null}
      <div className="flex flex-col gap-3">
        {data.auditEvents.slice(-8).map((event) => (
          <div key={event.id} className="border-l-2 pl-3 text-ui-sm">
            <p className="font-medium">{describeHealEvent(event)}</p>
          </div>
        ))}
      </div>
      {data.latestPatch ? (
        <pre className="max-w-full overflow-x-auto rounded-lg border p-3 text-code-xs">
          {data.latestPatch.diff}
        </pre>
      ) : null}
    </>
  )
}

function CheckPane(props: {
  readonly check: Check | null
  readonly heals: readonly RunSummary[]
  readonly healing: RepositoryHealStatus | undefined
  readonly defaultBranch: string | null
  /** The repository chat a fix is queued in; null when there is no local clone to fix it in. */
  readonly chatKey: string | null
  readonly onOpen: (pane: RepoPane) => void
  readonly onQueued: () => void
}): ReactNode {
  const { check, chatKey } = props
  // Read so the button turns to Queued (and back) as the chat's queue changes.
  useMessageQueueStore((state) => (chatKey === null ? null : queueOf(state.queues, chatKey)))
  if (!check) return <Missing />
  const failed = check.conclusion === 'failure' || check.conclusion === 'timed_out'
  const run = healFor(props.heals, check.sha)
  return (
    <>
      <h1 className="text-ui-lg font-medium">{check.name}</h1>
      <p className="text-ui-sm text-muted-foreground">
        {check.branch ?? 'unknown branch'} · {check.conclusion ?? check.status} ·{' '}
        <span className="font-mono">{check.sha.slice(0, 8)}</span> · {dateLabel(check.updatedAt)}
      </p>
      {failed ? (
        <div className="flex flex-wrap items-center gap-2 text-ui-sm">
          <span className="text-muted-foreground">Automatic heal:</span>
          <HealProgress
            run={run}
            healing={props.healing}
            branch={check.branch}
            defaultBranch={props.defaultBranch}
            onOpen={props.onOpen}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {failed && chatKey !== null ? (
          isCheckFixQueued(chatKey, check) ? (
            <Button size="xs" variant="outline" disabled>
              Fix queued
            </Button>
          ) : (
            <Button
              size="xs"
              title="Queue a fix in this repository's agent chat"
              onClick={() => {
                if (queueCheckFix(chatKey, check, queuedAgentSelection())) props.onQueued()
                else toast.error(QUEUE_FIX_REFUSED)
              }}
            >
              <ListPlus />
              Fix with agent
            </Button>
          )
        ) : null}
        <GitHubLink url={check.url} />
      </div>
    </>
  )
}

function CommitPane(props: { readonly commit: Commit | null }): ReactNode {
  const { commit } = props
  if (!commit) return <Missing />
  const [subject, ...body] = commit.message.split('\n')
  return (
    <>
      <h1 className="text-ui-lg font-medium">{subject}</h1>
      <p className="text-ui-sm text-muted-foreground">
        <span className="font-mono">{commit.sha.slice(0, 8)}</span> · {commit.author} ·{' '}
        {dateLabel(commit.date)}
      </p>
      {body.join('\n').trim() ? (
        <p className="text-ui-sm whitespace-pre-wrap text-muted-foreground">
          {body.join('\n').trim()}
        </p>
      ) : null}
      <div>
        <GitHubLink url={commit.url} />
      </div>
    </>
  )
}

function PullPane(props: {
  readonly pr: PullRequest | null
  readonly healing: RepositoryHealStatus | undefined
}): ReactNode {
  const { pr } = props
  if (!pr) return <Missing />
  return (
    <>
      <h1 className="text-ui-lg font-medium">
        #{pr.number} {pr.title}
      </h1>
      <p className="font-mono text-ui-xs break-all text-muted-foreground">
        {pr.headBranch} → {pr.baseBranch}
      </p>
      <p className="text-ui-sm">{conflictNote(pr.mergeable, props.healing?.automatic)}</p>
      <div>
        <GitHubLink url={pr.url} />
      </div>
    </>
  )
}

function Missing(): ReactNode {
  return (
    <p className="text-ui-sm text-muted-foreground">
      This item is not in the current snapshot. Refresh the repository to load it again.
    </p>
  )
}

function mergeLabel(mergeable: PullRequest['mergeable']): string {
  if (mergeable === 'CONFLICTING') return 'Merge conflict'
  if (mergeable === 'UNKNOWN') return 'Mergeability pending'
  return 'Mergeable'
}

function conflictNote(mergeable: PullRequest['mergeable'], automatic: boolean | undefined): string {
  if (mergeable === 'CONFLICTING' && automatic === false) {
    return 'Automatic healing is paused for this repository.'
  }
  if (mergeable === 'CONFLICTING') {
    return 'The worker prepares a validated repair PR into the source branch. Drafts, forks and non-text conflicts require review.'
  }
  if (mergeable === 'UNKNOWN') return 'GitHub is calculating mergeability.'
  return 'No merge conflicts reported.'
}

function dateLabel(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleString()
}

function eventReason(payload: Record<string, unknown>): string {
  for (const key of ['reason', 'error', 'summary', 'message']) {
    const value = payload[key]
    if (typeof value === 'string') return describeHealReason(value)
  }
  return ''
}

const IMPACT_LABEL: Readonly<Record<PerformanceFinding['impact'], string>> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

const IMPACT_TONE: Readonly<Record<PerformanceFinding['impact'], string>> = {
  critical: 'bg-destructive/15 text-destructive',
  high: 'bg-warning/15 text-warning-foreground',
  medium: 'bg-info/15 text-info-foreground',
  low: 'bg-foreground/8 text-muted-foreground',
}

const PERF_AGENT_LABEL: Readonly<Record<string, string>> = {
  'perf-hot-paths': 'Computation',
  'perf-io': 'I/O and resources',
  'perf-ranker': 'Ranking',
}

function ImpactBadge(props: { readonly impact: PerformanceFinding['impact'] }): ReactNode {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-ui-xs font-medium',
        IMPACT_TONE[props.impact],
      )}
    >
      {IMPACT_LABEL[props.impact]}
    </span>
  )
}

function shortSha(sha: string | null): string {
  return sha === null ? 'HEAD' : sha.slice(0, 7)
}

/**
 * Starts a scan whenever the clone's HEAD is a commit the latest scan did not read, unless the
 * user switched automatic scans off for this folder. Each HEAD is tried once: a scan that failed
 * or was cancelled is not started again until HEAD moves or the user asks.
 */
function PerformanceAutoScan(props: {
  readonly clonePath: string | null
  readonly scan: PerformanceScan | undefined
  readonly onStart: () => void
}): ReactNode {
  const { clonePath, scan, onStart } = props
  const manual = usePerformanceSettingsStore((state) =>
    clonePath === null ? true : state.manualOnly.includes(clonePath),
  )
  const tried = useRef<string | null>(null)
  useEffect(() => {
    if (clonePath === null || scan === undefined || manual) return
    if (scan.state === 'running' || scan.headSha === null || scan.baseSha === scan.headSha) return
    if (tried.current === scan.headSha) return
    tried.current = scan.headSha
    onStart()
  }, [clonePath, scan, manual, onStart])
  return null
}

/** The rail's Performance tool: the scan's state, its controls, and the ranked findings. */
export function PerformancePanel(props: {
  readonly clonePath: string
  readonly scan: PerformanceScan | undefined
  readonly error: string | null
  readonly busy: boolean
  readonly activePane: RepoPane
  readonly onStart: () => void
  readonly onCancel: () => void
  readonly onOpen: (pane: RepoPane) => void
  readonly onQueueAll: () => void
}): ReactNode {
  const { scan } = props
  const auto = usePerformanceSettingsStore((state) => !state.manualOnly.includes(props.clonePath))
  const setAutoScan = usePerformanceSettingsStore((state) => state.setAutoScan)
  const running = scan?.state === 'running'
  const stale = scan !== undefined && scan.baseSha !== null && scan.baseSha !== scan.headSha
  const done = (scan?.agents ?? []).filter((agent) => agent.status === 'succeeded').length
  const activity = useScanActivity(scan?.runId ?? null, running)
  // The findings of a scan that finished while the panel was open come in one group at a time,
  // so the result is noticed; findings that were already there when it opened just show. Worked
  // out while rendering from the last value of `running` (React's pattern for state that follows
  // a prop), not in an effect, so the reveal starts on the same paint as the findings.
  const [wasRunning, setWasRunning] = useState(running)
  const [justFinished, setJustFinished] = useState(false)
  if (wasRunning !== running) {
    setWasRunning(running)
    setJustFinished(wasRunning && !running && scan?.state === 'succeeded')
  }

  let status: ReactNode
  if (scan === undefined) {
    status = props.error ?? (
      <WorkingShimmerText className={undefined}>Reading the last scan…</WorkingShimmerText>
    )
  } else if (running) {
    status = (
      <PerformanceScanHeadline
        commit={shortSha(scan.baseSha)}
        done={done}
        total={scan.agents.length || 3}
        startedAt={scan.startedAt}
      />
    )
  } else if (scan.state === 'none') status = 'Not scanned yet.'
  else if (scan.state === 'succeeded') {
    status = `${String(scan.findings.length)} ${scan.findings.length === 1 ? 'issue' : 'issues'} in ${shortSha(scan.baseSha)}${scan.finishedAt ? ` · ${dateLabel(new Date(scan.finishedAt).toISOString())}` : ''}`
  } else
    status =
      scan.error ?? (scan.state === 'cancelled' ? 'The scan was cancelled.' : 'The scan failed.')

  return (
    <HoverCardGroup>
      <div className="flex flex-col gap-3 pb-3">
        <div className="flex flex-col gap-2 px-2">
          <p
            role="status"
            className={cn(
              'text-ui-xs text-pretty',
              scan?.state === 'failed' || (scan === undefined && props.error)
                ? 'text-destructive'
                : 'text-muted-foreground',
            )}
          >
            {status}
          </p>
          {stale && !running ? (
            <p className="text-ui-xs text-muted-foreground">
              HEAD is now {shortSha(scan?.headSha ?? null)}; these findings are from an older
              commit.
            </p>
          ) : null}
          {props.error && scan !== undefined ? (
            <p role="alert" className="text-ui-xs text-destructive">
              {props.error}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {running ? (
              <Button size="xs" variant="outline" disabled={props.busy} onClick={props.onCancel}>
                <Square />
                Cancel scan
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={props.busy || (scan === undefined && !props.error)}
                onClick={props.onStart}
              >
                <Gauge />
                {scan?.state === 'none' ? 'Scan now' : 'Scan again'}
              </Button>
            )}
            {!running && (scan?.findings.length ?? 0) > 0 ? (
              <Button
                size="xs"
                variant="outline"
                onClick={props.onQueueAll}
                title="Queue an agent fix for every finding, worst first"
              >
                <ListPlus />
                Queue all fixes
              </Button>
            ) : null}
            <label className="ml-auto flex items-center gap-2 text-ui-xs text-muted-foreground">
              Scan on new commits
              <Switch
                checked={auto}
                onCheckedChange={(next) => setAutoScan(props.clonePath, next)}
                aria-label="Scan for performance problems when HEAD changes"
              />
            </label>
          </div>
          {running ? (
            <PerformanceScanProgress
              scan={scan}
              activity={activity}
              agentLabel={(name) => PERF_AGENT_LABEL[name] ?? name}
            />
          ) : null}
        </div>
        {/* Findings arrive together at the end of a scan; until then their place is held. */}
        {running && scan.findings.length === 0 ? (
          <PerformanceFindingsPlaceholder label="Findings appear here when the scan finishes." />
        ) : scan === undefined && props.error === null ? (
          <PerformanceFindingsPlaceholder label="Loading findings…" />
        ) : null}
        {running && scan.findings.length === 0
          ? null
          : PERF_IMPACT_ORDER.map((impact, order) => {
              const rows = (scan?.findings ?? [])
                .map((finding, index) => ({ finding, index }))
                .filter(({ finding }) => finding.impact === impact)
              return (
                <div
                  key={impact}
                  className={cn(
                    justFinished &&
                      'motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:fill-mode-both motion-safe:duration-300',
                  )}
                  // Worst first, 70ms apart: the four groups are all in within a third of a second.
                  style={justFinished ? { animationDelay: `${String(order * 70)}ms` } : undefined}
                >
                  <PanelGroup
                    title={`${IMPACT_LABEL[impact]} (${String(rows.length)})`}
                    rows={rows.map(({ finding, index }) => (
                      <ToolRow
                        key={`${finding.file}:${String(finding.line)}:${finding.title}`}
                        title={finding.title}
                        meta={`${finding.file.split('/').at(-1) ?? finding.file}${finding.line ? `:${String(finding.line)}` : ''}`}
                        selected={props.activePane === `perf:${String(index)}`}
                        previewTitle={finding.title}
                        previewLines={[
                          `${IMPACT_LABEL[finding.impact]} · ${finding.category} · ${finding.effort} fix`,
                          finding.evidence,
                        ].filter((line) => line.length > 0)}
                        onSelect={() => props.onOpen(`perf:${String(index)}`)}
                      />
                    ))}
                    empty={null}
                  />
                </div>
              )
            })}
      </div>
    </HoverCardGroup>
  )
}

const PERF_IMPACT_ORDER: readonly PerformanceFinding['impact'][] = [
  'critical',
  'high',
  'medium',
  'low',
]

/** One finding: where it is, why it is slow and what to change. */
function FindingPane(props: {
  readonly finding: PerformanceFinding | null
  readonly scan: PerformanceScan | undefined
  readonly chatKey: string
  readonly onOpenFile: ((path: string, line: number | null) => void) | null
  readonly onQueued: () => void
}): ReactNode {
  const { finding } = props
  // Read so the button turns to Queued (and back) as the chat's queue changes.
  useMessageQueueStore((state) => queueOf(state.queues, props.chatKey))
  if (finding === null) {
    return (
      <p className="text-ui-sm text-muted-foreground">
        This finding is not in the latest scan any more.
      </p>
    )
  }
  const location = `${finding.file}${finding.line ? `:${String(finding.line)}` : ''}`
  return (
    <>
      <div className="flex flex-col gap-2">
        <h1 className="text-ui-lg font-medium">{finding.title}</h1>
        <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
          <ImpactBadge impact={finding.impact} />
          <span>{finding.category}</span>
          <span aria-hidden="true">·</span>
          <span>{finding.effort} fix</span>
          <span aria-hidden="true">·</span>
          <span>scanned at {shortSha(props.scan?.baseSha ?? null)}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded-sm bg-foreground/5 px-1.5 py-0.5 text-code-xs break-all">
          {location}
        </code>
        {props.onOpenFile ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => props.onOpenFile?.(finding.file, finding.line)}
          >
            Open file
          </Button>
        ) : null}
        {isFixQueued(props.chatKey, finding) ? (
          <Button size="xs" variant="outline" disabled>
            Fix queued
          </Button>
        ) : (
          <Button
            size="xs"
            onClick={() => {
              if (
                queuePerformanceFixes(
                  props.chatKey,
                  [finding],
                  props.scan?.baseSha ?? null,
                  queuedAgentSelection(),
                ) > 0
              )
                props.onQueued()
              else toast.error(QUEUE_FIX_REFUSED)
            }}
          >
            <ListPlus />
            Queue fix
          </Button>
        )}
      </div>
      {finding.evidence ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
            Why it is slow
          </h2>
          <p className="text-ui-sm whitespace-pre-wrap">{finding.evidence}</p>
        </section>
      ) : null}
      {finding.fix ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
            Suggested fix
          </h2>
          <p className="text-ui-sm whitespace-pre-wrap">{finding.fix}</p>
        </section>
      ) : null}
      <p className="text-ui-xs text-muted-foreground">
        Found by a read-only scan of the committed code. Nothing was changed or run until you queue
        a fix; the agent then works on it in this repository's chat.
      </p>
    </>
  )
}
