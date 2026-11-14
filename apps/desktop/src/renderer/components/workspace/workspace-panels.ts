import {
  Bot,
  FileCode2,
  FileDiff,
  FolderTree,
  Globe,
  Share2,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react'
import { type BrowserTab, type TerminalInfo } from '@adamant/desktop-contract'
import { type PaneDescriptor } from '@/components/workspace-shell/shell-types'
import {
  pathBaseName,
  workspacePaneKind,
  workspacePaneTarget,
  type WorkspacePaneId,
  type WorkspacePanelId,
} from '@/stores/workspace-view/workspace-panes'

interface PanelMeta {
  readonly title: string
  readonly icon: LucideIcon
}

/** The rail's icons and the sidebar's headers. */
export const WORKSPACE_PANEL_META: Readonly<Record<WorkspacePanelId, PanelMeta>> = {
  agent: { title: 'Agent', icon: Bot },
  terminals: { title: 'Terminals', icon: SquareTerminal },
  browsers: { title: 'Browsers', icon: Globe },
  changes: { title: 'Changes', icon: FileDiff },
  files: { title: 'Files', icon: FolderTree },
  sharing: { title: 'Sharing', icon: Share2 },
}

/** What the strip needs to name a terminal or a browser tab: main's lists, when they are read. */
export interface PaneNameSources {
  readonly terminals: ReadonlyArray<TerminalInfo>
  readonly browserTabs: ReadonlyArray<BrowserTab>
}

function terminalTitle(terminal: TerminalInfo | undefined): string {
  if (terminal === undefined) return 'Terminal'
  return terminal.title ?? terminal.process ?? pathBaseName(terminal.cwd)
}

function browserTitle(tab: BrowserTab | undefined): string {
  if (tab === undefined || tab.url === '') return 'New tab'
  if (tab.title !== '') return tab.title
  try {
    return new URL(tab.url).host
  } catch {
    return tab.url
  }
}

/** How a workspace pane reads as a tab: its kind's icon and a short title. */
export function describeWorkspacePane(
  pane: WorkspacePaneId,
  sources: PaneNameSources,
): PaneDescriptor {
  const target = workspacePaneTarget(pane)
  switch (workspacePaneKind(pane)) {
    case 'agent':
      return { title: 'Agent', icon: Bot, detail: null }
    case 'changes':
      return { title: 'Changes', icon: FileDiff, detail: null }
    case 'terminal': {
      const terminal = sources.terminals.find((candidate) => candidate.id === target)
      return { title: terminalTitle(terminal), icon: SquareTerminal, detail: terminal?.cwd ?? null }
    }
    case 'browser': {
      const tab = sources.browserTabs.find((candidate) => candidate.id === target)
      return { title: browserTitle(tab), icon: Globe, detail: tab?.url || null }
    }
    case 'file':
      return { title: pathBaseName(target), icon: FileCode2, detail: target }
  }
}
