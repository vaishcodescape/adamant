// A local folder or worktree on the workspace shell: the rail of its panels, a sidebar (Changes
// and Files together, or one other panel), and a canvas of tabbed panes (the agent prompt,
// terminals, browser tabs, the diff and files).
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { FileDiff, FolderOpen, FolderTree, Globe, Share2, SquareTerminal } from 'lucide-react'
import { type BrowserTab, type TerminalInfo, type WorkspaceFolder } from '@adamant/shared'
import { BrowserPane } from '@/components/browser/browser-pane'
import { BrowsersPanel } from '@/components/browser/browsers-panel'
import { TerminalPane } from '@/components/terminal/terminal-pane'
import { TerminalsPanel } from '@/components/terminal/terminals-panel'
import { WINDOW_CORNER_RESERVE_CLASS } from '@/components/layout/header/window-corner-actions'
import { AgentPanel, WorkspaceAgentPane } from '@/components/workspace/agent-pane'
import {
  ChangesPanel,
  ChangesPanelActions,
  ChangesPanelSummary,
  changedFileCount,
} from '@/components/workspace/changes-panel'
import { WorkspaceChangesPane } from '@/components/workspace/changes-pane'
import { WorkspaceFilePane } from '@/components/workspace/file-pane'
import { FilesPanel, FilesPanelActions } from '@/components/workspace/files-panel'
import {
  useWorkspaceActions,
  type WorkspaceActions,
} from '@/components/workspace/use-workspace-actions'
import { NoFolderNote } from '@/components/workspace/workspace-empty'
import {
  WORKSPACE_PANEL_META,
  describeWorkspacePane,
  type PaneNameSources,
} from '@/components/workspace/workspace-panels'
import {
  WorkspaceAgentComposer,
  focusWorkspaceAgentComposer,
} from '@/components/workspace/workspace-agent-composer'
import { WorkspaceNavigator } from '@/components/workspace/workspace-navigator'
import { WorkspaceSharingPanel } from '@/components/workspace/workspace-sharing'
import { PaneCanvas } from '@/components/workspace-shell/pane-canvas'
import { PaneFrame } from '@/components/workspace-shell/pane-frame'
import { ShellRail } from '@/components/workspace-shell/shell-rail'
import { ShellSidebar } from '@/components/workspace-shell/shell-sidebar'
import {
  shellPanelDomId,
  type PaneCanvasController,
  type PaneOpenerItem,
  type ShellPanel,
} from '@/components/workspace-shell/shell-types'
import { useShellKeybindings } from '@/components/workspace-shell/use-shell-keybindings'
import { Badge } from '@/components/ui/badge'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useBrowserTabOpened, useBrowserTabs } from '@/hooks/api/use-browser-tabs'
import { useTerminals } from '@/hooks/api/use-terminals'
import { useWorkspaceFolderQuery, useWorkspaceStatusQuery } from '@/hooks/api/use-workspace-files'
import { useWorkspaceWatch } from '@/hooks/api/use-workspace-watch'
import { useRevealPath, useWorkspacesQuery } from '@/hooks/api/use-workspaces'
import { desktopBridge } from '@/lib/api/data-client'
import { discardBuffer, setEditorAskHandler } from '@/lib/editor/editor-session'
import { navigateToTabIntent, prepareTabIntent, workspaceTabIntent } from '@/lib/tab-navigation'
import { cn } from '@/lib/utils'
import { bufferKey, dirtyPathsIn, useEditorBuffers } from '@/stores/editor/editor-buffers'
import { useKeybindingStore } from '@/stores/settings/keybinding-store'
import { useTabsStore } from '@/stores/tabs/store'
import { type PaneGroupId } from '@/stores/workspace-view/pane-layout'
import { isNavigatorPanel, navigatorMembers } from '@/stores/workspace-view/workspace-navigator'
import {
  EMPTY_WORKSPACE_KEY,
  WORKSPACE_PANEL_IDS,
  browserPaneId,
  terminalPaneId,
  workspaceKeyOf,
  workspacePaneKind,
  workspacePaneTarget,
  workspacePathFromKey,
  type WorkspacePaneId,
  type WorkspacePanelId,
} from '@/stores/workspace-view/workspace-panes'
import {
  WORKSPACE_PANE_POLICY,
  useWorkspaceLayout,
  useWorkspaceViewStore,
  workspaceLayoutOf,
} from '@/stores/workspace-view/workspace-view-store'
import { useWorkspaceSelectionStore } from '@/stores/workspaces/workspace-selection-store'

const NO_TERMINALS: ReadonlyArray<TerminalInfo> = []
const NO_TABS: ReadonlyArray<BrowserTab> = []

/**
 * A workspace's tab. Keyed by folder, so one folder's scroll and focus never carry over to the
 * next when the route only changes its parameter.
 */
export function WorkspaceSurface(props: { readonly workspaceKey: string }): ReactNode {
  return <WorkspaceSurfaceBody key={props.workspaceKey} workspaceKey={props.workspaceKey} />
}

function WorkspaceSurfaceBody(props: { readonly workspaceKey: string }): ReactNode {
  const { workspaceKey } = props
  const path = workspacePathFromKey(workspaceKey)
  const navigate = useNavigate()
  // A route reached by Back or Forward has its tab put back in the strip here.
  useEffect(() => {
    prepareTabIntent(workspaceTabIntent(workspaceKey))
  }, [workspaceKey])
  const folderQuery = useWorkspaceFolderQuery(path)
  const folder = folderQuery.data ?? null
  const openFolder = (added: string): void =>
    navigateToTabIntent(navigate, workspaceTabIntent(workspaceKeyOf(added)), undefined)
  // Until a saved folder opens in its place, the folderless tab reads as opening, not empty.
  const savedFolder = useSavedFolderToOpen(path === null)

  let note: { title: string; note: string } | null = null
  if (savedFolder === 'none' && (path === null || desktopBridge() === null)) {
    note = {
      title: 'No folder yet',
      note: 'Add a repository folder to work in it here: its changes, its files, terminals and an agent prompt bound to it.',
    }
  } else if (savedFolder === 'none' && folderQuery.isError) {
    note = { title: 'This folder is not available', note: folderQuery.error.message }
  }

  return (
    <div
      data-testid="workspace-surface"
      data-workspace-key={workspaceKey}
      className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-canvas text-canvas-foreground"
    >
      <WorkspaceHeader
        folder={folder}
        path={path}
        loading={folderQuery.isPending && path !== null}
      />
      <WorkspaceBody
        workspaceKey={workspaceKey}
        folder={folder}
        note={note}
        onFolderAdded={openFolder}
      />
    </div>
  )
}

/**
 * For the folderless Workspace tab: the saved folder it opens instead, so a folder added once
 * is never asked for again. The workspace chip's choice comes first, then the first saved
 * folder. Opens it in place, dropping this tab, and says 'loading' until the list is read and
 * 'none' when nothing is saved.
 */
function useSavedFolderToOpen(folderless: boolean): 'loading' | 'none' | 'opening' {
  const navigate = useNavigate()
  const workspaces = useWorkspacesQuery()
  const chosenWorktree = useWorkspaceSelectionStore((state) =>
    state.mode === 'existing-worktree' ? state.worktreePath : null,
  )
  const selectedFolder = useWorkspaceSelectionStore((state) => state.workspacePath)
  const saved = workspaces.data ?? null
  let target: string | null = null
  if (folderless && saved !== null && saved.length > 0) {
    // A chosen worktree is not in the folder list; main checks it when its tab opens.
    target =
      chosenWorktree ??
      saved.find((workspace) => workspace.path === selectedFolder)?.path ??
      saved[0]?.path ??
      null
  }
  useEffect(() => {
    if (target === null) return
    navigateToTabIntent(navigate, workspaceTabIntent(workspaceKeyOf(target)), { replace: true })
    useTabsStore.getState().dropRef({ kind: 'workspace', id: EMPTY_WORKSPACE_KEY })
  }, [navigate, target])
  if (!folderless || desktopBridge() === null) return 'none'
  if (target !== null) return 'opening'
  return saved === null && !workspaces.isError ? 'loading' : 'none'
}

function WorkspaceHeader(props: {
  readonly folder: WorkspaceFolder | null
  readonly path: string | null
  readonly loading: boolean
}): ReactNode {
  const { folder } = props
  const reveal = useRevealPath()
  return (
    <header
      data-testid="workspace-header"
      className={cn('flex h-11 shrink-0 items-center gap-3 pl-4', WINDOW_CORNER_RESERVE_CLASS)}
    >
      <h1 className="min-w-0 truncate text-ui-sm font-medium">{folder?.name ?? 'Workspace'}</h1>
      {folder === null ? (
        props.loading ? (
          <Skeleton className="h-4 w-32 shrink-0" />
        ) : null
      ) : (
        <>
          {folder.isWorktree ? (
            <Badge variant="muted">Worktree of {folder.workspaceName}</Badge>
          ) : null}
          <span className="shrink-0 font-mono text-ui-xs text-muted-foreground">
            {folder.branch ?? 'detached HEAD'}
          </span>
          <StartTruncatedText className="block min-w-0 flex-1 text-ui-xs text-muted-foreground">
            {folder.path}
          </StartTruncatedText>
          <TooltipWrapper label="Reveal in file manager" side="bottom" sideOffset={4} align="end">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Reveal in file manager"
              onClick={() => reveal(folder.path)}
            >
              <FolderOpen className="size-4" />
            </Button>
          </TooltipWrapper>
        </>
      )}
    </header>
  )
}

/**
 * The store's layout actions for one folder, in the shape the shell's canvas calls. Closing a
 * file tab whose buffer holds unsaved edits asks first, through `confirmClose`.
 */
function useWorkspaceCanvasController(
  workspaceKey: string,
  folderPath: string | null,
  confirmClose: (pane: WorkspacePaneId) => void,
): PaneCanvasController<WorkspacePaneId> {
  return useMemo(() => {
    const store = useWorkspaceViewStore.getState
    const unsaved = (pane: WorkspacePaneId): boolean =>
      folderPath !== null &&
      workspacePaneKind(pane) === 'file' &&
      useEditorBuffers.getState().buffers[bufferKey(folderPath, workspacePaneTarget(pane))]
        ?.dirty === true
    return {
      select: (group, pane) => store().selectPane(workspaceKey, group, pane),
      close: (pane) => {
        if (unsaved(pane)) confirmClose(pane)
        else store().closePane(workspaceKey, pane)
      },
      closeOthers: (group, pane) => store().closeOtherPanes(workspaceKey, group, pane),
      closeToRight: (group, pane) => store().closePanesToRight(workspaceKey, group, pane),
      split: (pane, direction) => store().splitPane(workspaceKey, pane, direction),
      moveToOtherGroup: (pane) => store().movePaneToOtherGroup(workspaceKey, pane),
      move: (pane, group, index) => store().movePane(workspaceKey, pane, group, index),
      focusGroup: (group) => store().focusGroup(workspaceKey, group),
      closeSecondaryGroup: () => store().closeSecondaryGroup(workspaceKey),
      setSplitRatio: (ratio) => store().setSplitRatio(workspaceKey, ratio),
    }
  }, [workspaceKey, folderPath, confirmClose])
}

function WorkspaceBody(props: {
  readonly workspaceKey: string
  readonly folder: WorkspaceFolder | null
  /** Set when there is no folder to show, with what to say instead. */
  readonly note: { readonly title: string; readonly note: string } | null
  readonly onFolderAdded: (path: string) => void
}): ReactNode {
  const { workspaceKey, folder, note } = props
  const scopeId = useId()
  const folderPath = folder?.path ?? null
  const panel = useWorkspaceViewStore((state) => state.panel)
  const hiddenPanels = useWorkspaceViewStore((state) => state.hiddenPanels.workspace)
  const togglePanel = useWorkspaceViewStore((state) => state.togglePanel)
  const layout = useWorkspaceLayout(workspaceKey)
  const actions = useWorkspaceActions(workspaceKey, folderPath)
  const [closing, setClosing] = useState<WorkspacePaneId | null>(null)
  const controller = useWorkspaceCanvasController(workspaceKey, folderPath, setClosing)
  const dirtyPaths = useEditorBuffers((state) =>
    folderPath === null ? NO_PATHS : dirtyPathsKey(dirtyPathsIn(state.buffers, folderPath)),
  )
  useEditorAskHandler(workspaceKey)
  useWorkspaceWatch(folderPath)
  const terminals = useTerminals()
  const browserTabs = useBrowserTabs()
  const status = useWorkspaceStatusQuery(folderPath)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const sources: PaneNameSources = {
    terminals: terminals.data ?? NO_TERMINALS,
    browserTabs: browserTabs.data ?? NO_TABS,
  }

  usePrunedPanes(workspaceKey, terminals.data, browserTabs.data)
  useBrowserTabOpened((opened) => {
    // A link opened from a tab in this workspace opens beside it here.
    const current = workspaceLayoutOf(useWorkspaceViewStore.getState().layouts, workspaceKey)
    const open = [...current.primary.tabs, ...(current.secondary?.tabs ?? [])]
    if (!open.includes(browserPaneId(opened.openerId))) return
    if (opened.foreground) actions.openBrowserTab(opened.tabId)
  })
  useWorkspaceKeybindings(workspaceKey, actions, () => {
    actions.showPanel('files')
    requestAnimationFrame(() => searchRef.current?.focus())
  })
  const opener = useWorkspaceOpener(actions, folderPath !== null)

  const counts: Partial<Record<WorkspacePanelId, number>> = {
    changes: status.data === undefined ? 0 : changedFileCount(status.data),
    terminals: (terminals.data ?? NO_TERMINALS).filter((terminal) => terminal.status === 'running')
      .length,
    browsers: (browserTabs.data ?? NO_TABS).length,
  }
  // Changes and Files share a sidebar once a folder is open and neither is hidden.
  const navigator =
    folder !== null &&
    panel !== null &&
    isNavigatorPanel(panel) &&
    navigatorMembers(hiddenPanels).length > 1
      ? panel
      : null
  const panels: ReadonlyArray<ShellPanel<WorkspacePanelId>> = WORKSPACE_PANEL_IDS.map((id) => ({
    id,
    title: WORKSPACE_PANEL_META[id].title,
    icon: WORKSPACE_PANEL_META[id].icon,
    count: counts[id] ?? 0,
  }))

  const renderPane = (pane: WorkspacePaneId): ReactNode => {
    if (folder === null) {
      return (
        <NoFolderNote
          title={note?.title ?? 'Opening the folder…'}
          note={note?.note ?? ''}
          onAdded={props.onFolderAdded}
          layout="pane"
        />
      )
    }
    const target = workspacePaneTarget(pane)
    switch (workspacePaneKind(pane)) {
      case 'agent':
        return (
          <WorkspaceAgentPane
            workspaceKey={workspaceKey}
            folder={folder}
            onOpenFile={actions.openFile}
          />
        )
      case 'changes':
        return (
          <WorkspaceChangesPane
            workspaceKey={workspaceKey}
            folderPath={folder.path}
            actions={actions}
          />
        )
      case 'terminal':
        return <TerminalPane terminalId={target} />
      case 'browser':
        return <BrowserPane tabId={target} />
      case 'file':
        return (
          <WorkspaceFilePane
            folderPath={folder.path}
            path={target}
            onReveal={actions.revealInTree}
          />
        )
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <ShellRail
        scopeId={scopeId}
        testId="workspace"
        label="Workspace panels"
        surface="workspace"
        panels={panels}
        activePanel={panel}
        {...(navigator !== null
          ? {
              groupedWith: navigatorMembers(hiddenPanels).filter((id) => id !== navigator),
              controlsId: shellPanelDomId(scopeId, 'navigator'),
            }
          : {})}
        onSelect={togglePanel}
        dividesSidebar={panel !== null}
      />
      {navigator !== null && folder !== null ? (
        <WorkspaceNavigator
          scopeId={scopeId}
          workspaceKey={workspaceKey}
          folder={folder}
          actions={actions}
          activePane={activePaneOf(layout)}
          searchRef={searchRef}
        />
      ) : panel === null ? null : (
        <WorkspaceSidebar
          scopeId={scopeId}
          workspaceKey={workspaceKey}
          panel={panel}
          folder={folder}
          note={note}
          actions={actions}
          activePane={activePaneOf(layout)}
          searchRef={searchRef}
          onFolderAdded={props.onFolderAdded}
        />
      )}
      <PaneFrame>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <PaneCanvas
              scopeId={scopeId}
              testId="workspace"
              layout={layout}
              policy={WORKSPACE_PANE_POLICY}
              describe={(pane) => {
                const described = describeWorkspacePane(pane, sources)
                return workspacePaneKind(pane) === 'file' &&
                  dirtyPaths.split('\n').includes(workspacePaneTarget(pane))
                  ? { ...described, modified: true }
                  : described
              }}
              renderPane={renderPane}
              controller={controller}
              opener={opener}
              splitBlockedReason="Open a terminal, a file or Changes to split it off"
            />
          </div>
          <WorkspaceAgentComposer
            workspaceKey={workspaceKey}
            folderPath={folderPath}
            onOpenChange={actions.openChanges}
            onSent={() => actions.openPane('agent')}
            branch={folder?.branch ?? null}
          />
        </div>
      </PaneFrame>
      <ConfirmDestructiveDialog
        open={closing !== null}
        onOpenChange={(open) => {
          if (!open) setClosing(null)
        }}
        title="Discard unsaved changes?"
        description={`${closing === null ? 'This file' : workspacePaneTarget(closing)} has edits that are not saved. Closing the tab throws them away.`}
        cascadeSummary={null}
        actionLabel="Discard and close"
        isPending={false}
        blockedReason={null}
        onConfirm={() => {
          if (closing !== null && folderPath !== null) {
            discardBuffer(bufferKey(folderPath, workspacePaneTarget(closing)))
            useWorkspaceViewStore.getState().closePane(workspaceKey, closing)
          }
          setClosing(null)
        }}
      />
    </div>
  )
}

const NO_PATHS = ''

/** The set as one string, so the store selector returns an equal value until it changes. */
function dirtyPathsKey(paths: ReadonlySet<string>): string {
  return [...paths].sort().join('\n')
}

/**
 * "Ask Adamant" in an editor of this workspace: the selection, as the buffer holds it, goes into
 * the workspace's agent prompt after whatever is drafted there, and the prompt takes focus.
 */
function useEditorAskHandler(workspaceKey: string): void {
  useEffect(() => {
    setEditorAskHandler((prompt) => {
      const store = useWorkspaceViewStore.getState()
      const draft = Object.hasOwn(store.agentDrafts, workspaceKey)
        ? (store.agentDrafts[workspaceKey] ?? '')
        : ''
      const joined = draft.trim().length === 0 ? prompt : `${draft.trimEnd()}\n\n${prompt}`
      store.setAgentDraft(workspaceKey, joined)
      requestAnimationFrame(focusWorkspaceAgentComposer)
    })
    return () => setEditorAskHandler(null)
  }, [workspaceKey])
}

function activePaneOf(layout: ReturnType<typeof workspaceLayoutOf>): WorkspacePaneId {
  return layout.focused === 'secondary' && layout.secondary !== null
    ? layout.secondary.active
    : layout.primary.active
}

/**
 * Closes the tabs of terminals and browser tabs main no longer has: one killed from its panel,
 * or one that ended with the last session. Only once the list has been read, so a tab is never
 * closed for a list that is still loading.
 */
function usePrunedPanes(
  workspaceKey: string,
  terminals: ReadonlyArray<TerminalInfo> | undefined,
  browserTabs: ReadonlyArray<BrowserTab> | undefined,
): void {
  useEffect(() => {
    const store = useWorkspaceViewStore.getState()
    const layout = workspaceLayoutOf(store.layouts, workspaceKey)
    const open = [...layout.primary.tabs, ...(layout.secondary?.tabs ?? [])]
    for (const pane of open) {
      const kind = workspacePaneKind(pane)
      const target = workspacePaneTarget(pane)
      const gone =
        (kind === 'terminal' &&
          terminals !== undefined &&
          !terminals.some((terminal) => terminal.id === target)) ||
        (kind === 'browser' &&
          browserTabs !== undefined &&
          !browserTabs.some((tab) => tab.id === target))
      if (gone) store.closePane(workspaceKey, pane)
    }
  }, [workspaceKey, terminals, browserTabs])
}

/** The rows of the strip's "+" menu, each with the chord bound to the same action. */
function useWorkspaceOpener(
  actions: WorkspaceActions,
  hasFolder: boolean,
): ReadonlyArray<PaneOpenerItem> {
  const bindings = useKeybindingStore((state) => state.bindings)
  const noFolder = hasFolder ? null : 'Add a folder first.'
  return [
    {
      id: 'terminal',
      label: 'New terminal',
      icon: SquareTerminal,
      shortcut: bindings['pane.open.terminal'] ?? null,
      disabledReason: noFolder,
      onSelect: actions.newTerminal,
    },
    {
      id: 'browser',
      label: 'New browser tab',
      icon: Globe,
      shortcut: bindings['pane.open.browser'] ?? null,
      disabledReason: null,
      onSelect: actions.newBrowserTab,
    },
    {
      id: 'changes',
      label: 'Changes',
      icon: FileDiff,
      shortcut: bindings['pane.open.changes'] ?? null,
      disabledReason: noFolder,
      onSelect: () => actions.openPane('changes'),
    },
    {
      id: 'files',
      label: 'Files',
      icon: FolderTree,
      shortcut: bindings['pane.open.files'] ?? null,
      disabledReason: noFolder,
      onSelect: () => actions.showPanel('files'),
    },
    {
      id: 'sharing',
      label: 'Sharing',
      icon: Share2,
      shortcut: bindings['pane.open.sharing'] ?? null,
      disabledReason: null,
      onSelect: () => actions.showPanel('sharing'),
    },
  ]
}

/** The pane actions, acting on this folder while it is the surface on screen. */
function useWorkspaceKeybindings(
  workspaceKey: string,
  actions: WorkspaceActions,
  openFiles: () => void,
): void {
  const store = useWorkspaceViewStore.getState
  const focused = (): { group: PaneGroupId; pane: WorkspacePaneId } => {
    const layout = workspaceLayoutOf(store().layouts, workspaceKey)
    const group =
      layout.focused === 'secondary' && layout.secondary !== null ? 'secondary' : 'primary'
    return { group, pane: activePaneOf(layout) }
  }
  useShellKeybindings({
    'pane.tab.next': () => store().cyclePane(workspaceKey, 1),
    'pane.tab.prev': () => store().cyclePane(workspaceKey, -1),
    'pane.tab.close': () => store().closePane(workspaceKey, focused().pane),
    'pane.split.right': () => store().splitPane(workspaceKey, focused().pane, 'row'),
    'pane.split.down': () => store().splitPane(workspaceKey, focused().pane, 'column'),
    'pane.group.focus-other': () => store().focusOtherGroup(workspaceKey),
    'pane.sidebar.toggle': () => store().toggleSidebar(),
    'pane.open.terminal': actions.newTerminal,
    'pane.open.browser': actions.newBrowserTab,
    'pane.open.changes': () => actions.openPane('changes'),
    'pane.open.files': openFiles,
    'pane.open.sharing': () => actions.showPanel('sharing'),
  })
}

function WorkspaceSidebar(props: {
  readonly scopeId: string
  readonly workspaceKey: string
  readonly panel: WorkspacePanelId
  readonly folder: WorkspaceFolder | null
  readonly note: { readonly title: string; readonly note: string } | null
  readonly actions: WorkspaceActions
  readonly activePane: WorkspacePaneId
  readonly searchRef: RefObject<HTMLInputElement | null>
  readonly onFolderAdded: (path: string) => void
}): ReactNode {
  const { panel, folder, actions } = props
  const meta = WORKSPACE_PANEL_META[panel]
  const activeTarget = workspacePaneTarget(props.activePane)
  const activeKind = workspacePaneKind(props.activePane)
  // The two lists that live in main draw their own header and work without a folder.
  const ownHeader = panel === 'terminals' || panel === 'browsers'

  let body: ReactNode
  if (panel === 'terminals') {
    body = (
      <TerminalsPanel
        cwd={folder?.path ?? null}
        activeTerminalId={activeKind === 'terminal' ? activeTarget : null}
        onOpen={(terminalId) => actions.openPane(terminalPaneId(terminalId))}
      />
    )
  } else if (panel === 'browsers') {
    body = (
      <BrowsersPanel
        activeTabId={activeKind === 'browser' ? activeTarget : null}
        onOpen={actions.openBrowserTab}
      />
    )
  } else if (folder === null) {
    body = (
      <NoFolderNote
        title={props.note?.title ?? 'Opening the folder…'}
        note={props.note?.note ?? ''}
        onAdded={props.onFolderAdded}
        layout="panel"
      />
    )
  } else {
    switch (panel) {
      case 'agent':
        body = (
          <AgentPanel
            workspaceKey={props.workspaceKey}
            folder={folder}
            onOpenPrompt={() => actions.openPane('agent')}
          />
        )
        break
      case 'changes':
        body = <ChangesPanel folderPath={folder.path} actions={actions} />
        break
      case 'files':
        body = (
          <FilesPanel
            workspaceKey={props.workspaceKey}
            folderPath={folder.path}
            actions={actions}
            searchRef={props.searchRef}
            activePath={activeKind === 'file' ? activeTarget : null}
          />
        )
        break
      case 'sharing':
        body = <WorkspaceSharingPanel folder={folder} />
        break
    }
  }

  const headerActions =
    folder === null ? null : panel === 'changes' ? (
      <ChangesPanelActions folderPath={folder.path} actions={actions} />
    ) : panel === 'files' ? (
      <FilesPanelActions folderPath={folder.path} />
    ) : null

  return (
    <ShellSidebar
      scopeId={props.scopeId}
      testId="workspace"
      panel={panel}
      title={meta.title}
      icon={meta.icon}
      summary={
        folder !== null && panel === 'changes' ? (
          <ChangesPanelSummary folderPath={folder.path} />
        ) : null
      }
      actions={headerActions}
      // The tree lays out its own search box over its own scroller.
      scrolls={panel !== 'files' && !ownHeader}
      header={!ownHeader}
    >
      {body}
    </ShellSidebar>
  )
}
