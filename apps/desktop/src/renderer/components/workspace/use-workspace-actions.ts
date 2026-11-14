import { useMemo } from 'react'
import { toast } from 'sonner'
import { type DiffScope } from '@adamant/desktop-contract'
import { browserAvailable, useBrowserTabCreate } from '@/hooks/api/use-browser-tabs'
import { terminalsAvailable, useTerminalCreate } from '@/hooks/api/use-terminals'
import {
  browserPaneId,
  directoryChain,
  filePaneId,
  parentDirectory,
  terminalPaneId,
  type WorkspacePaneId,
  type WorkspacePanelId,
} from '@/stores/workspace-view/workspace-panes'
import { useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

export interface WorkspaceActions {
  readonly openPane: (pane: WorkspacePaneId) => void
  /** Starts a shell in the folder and opens it as a tab. */
  readonly newTerminal: () => void
  readonly newBrowserTab: () => void
  readonly openTerminal: (terminalId: string) => void
  readonly openBrowserTab: (tabId: string) => void
  readonly openFile: (path: string) => void
  /** Unfolds the file tree to a directory, or to the root when null, and shows Files. */
  readonly revealInTree: (directory: string | null) => void
  /** Shows the diff: of one file or all, on one side of the index. */
  readonly openChanges: (scope: DiffScope, path: string | null) => void
  readonly showPanel: (panel: WorkspacePanelId) => void
  readonly creatingTerminal: boolean
  readonly creatingBrowserTab: boolean
}

/** What a workspace's panels, panes and keys do, bound to one folder. */
export function useWorkspaceActions(
  workspaceKey: string,
  folderPath: string | null,
): WorkspaceActions {
  const createTerminal = useTerminalCreate()
  const createBrowserTab = useBrowserTabCreate()
  const { mutate: startTerminal, isPending: creatingTerminal } = createTerminal
  const { mutate: startBrowserTab, isPending: creatingBrowserTab } = createBrowserTab
  return useMemo(() => {
    const store = useWorkspaceViewStore.getState
    const openPane = (pane: WorkspacePaneId, target: string | null = null): void =>
      store().openPane(workspaceKey, pane, target)
    return {
      openPane: (pane) => openPane(pane),
      newTerminal: () => {
        if (!terminalsAvailable()) {
          toast.error('Terminals are available in the desktop app.')
          return
        }
        startTerminal(
          { cwd: folderPath },
          {
            onSuccess: (terminal) => openPane(terminalPaneId(terminal.id)),
            onError: (error) => toast.error(error.message),
          },
        )
      },
      newBrowserTab: () => {
        if (!browserAvailable()) {
          toast.error('The browser is available in the desktop app.')
          return
        }
        startBrowserTab(null, {
          onSuccess: (tab) => openPane(browserPaneId(tab.id)),
          onError: (error) => toast.error(error.message),
        })
      },
      openTerminal: (terminalId) => openPane(terminalPaneId(terminalId)),
      openBrowserTab: (tabId) => openPane(browserPaneId(tabId)),
      openFile: (path) => {
        const parent = parentDirectory(path)
        if (parent !== null) store().expandDirectories(workspaceKey, directoryChain(parent))
        openPane(filePaneId(path))
      },
      revealInTree: (directory) => {
        if (directory !== null) store().expandDirectories(workspaceKey, directoryChain(directory))
        store().showPanel('files')
      },
      openChanges: (scope, path) => {
        store().setChangesView(workspaceKey, { scope, path })
        openPane('changes', path)
      },
      showPanel: (panel) => store().showPanel(panel),
      creatingTerminal,
      creatingBrowserTab,
    }
  }, [
    workspaceKey,
    folderPath,
    startTerminal,
    startBrowserTab,
    creatingTerminal,
    creatingBrowserTab,
  ])
}
