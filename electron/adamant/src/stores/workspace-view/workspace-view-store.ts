// What the workspace shell remembers. Two things are shared by every surface that uses the
// shell (a heal, a local workspace): the sidebar's width and which panels each rail shows. The
// rest belongs to the workspace view: its open panel, and each folder's canvas layout.
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { type DiffScope } from '@adamant/shared'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import {
  closeOtherPanes,
  closePane,
  closePanesToRight,
  closeSecondaryPaneGroup,
  cyclePane,
  defaultPaneLayout,
  focusOtherPaneGroup,
  focusPaneGroup,
  movePane,
  movePaneToOtherGroup,
  openPane,
  paneLayoutOf,
  rememberPaneLayout,
  sanitizePaneLayout,
  sanitizePaneLayoutMemory,
  selectPane,
  setPaneSplitRatio,
  splitPane,
  type PaneGroupId,
  type PaneLayout,
  type PaneLayoutMemory,
  type PanePolicy,
  type PaneReveal,
  type SplitDirection,
} from '@/stores/workspace-view/pane-layout'
import {
  isSavedWorkspacePaneId,
  isWorkspacePanelId,
  workspacePaneKind,
  type WorkspacePaneId,
  type WorkspacePanelId,
} from '@/stores/workspace-view/workspace-panes'

/** The surfaces drawn on the workspace shell. Each has its own rail, so its own hidden panels. */
export type ShellSurface = 'heal' | 'workspace'

export type WorkspacePaneLayout = PaneLayout<WorkspacePaneId>

export const SIDEBAR_DEFAULT_WIDTH = 256
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 560
// Enough for every folder anyone keeps arranged; older ones reopen in the default layout.
export const WORKSPACE_VIEW_MAX_FOLDERS = 50

/** The agent prompt is the workspace's own pane; every other one is opened beside it. */
export const WORKSPACE_PANE_POLICY: PanePolicy<WorkspacePaneId> = {
  anchor: 'agent',
  kindOf: workspacePaneKind,
}

export const DEFAULT_WORKSPACE_LAYOUT: WorkspacePaneLayout = defaultPaneLayout(
  WORKSPACE_PANE_POLICY.anchor,
)

const DEFAULT_PANEL: WorkspacePanelId = 'changes'

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)))
}

/** The panels a rail draws: all of them, less the hidden ones, in the rail's own order. */
export function visiblePanels<Id extends string>(
  panels: ReadonlyArray<Id>,
  hidden: ReadonlyArray<string>,
): Id[] {
  const shown = panels.filter((panel) => !hidden.includes(panel))
  // A rail with nothing on it has no way back, so a list that hides everything hides nothing.
  return shown.length === 0 ? [...panels] : shown
}

/**
 * The hidden list after one panel is hidden or shown. The last visible panel stays: the
 * sidebar always has a panel to draw, and the rail an icon to click.
 */
export function withPanelHidden(
  panels: ReadonlyArray<string>,
  hidden: ReadonlyArray<string>,
  panel: string,
  hide: boolean,
): string[] {
  const known = hidden.filter((id) => panels.includes(id) && id !== panel)
  if (!hide || !panels.includes(panel)) return known
  const stillShown = panels.filter((id) => id !== panel && !known.includes(id))
  return stillShown.length === 0 ? known : [...known, panel]
}

export function workspaceLayoutOf(
  layouts: Readonly<Record<string, WorkspacePaneLayout>>,
  workspaceKey: string,
): WorkspacePaneLayout {
  return paneLayoutOf(layouts, workspaceKey, DEFAULT_WORKSPACE_LAYOUT)
}

/** A layout read back from disk, made valid, without the tabs that end with the app. */
export function sanitizeWorkspaceLayout(value: unknown): WorkspacePaneLayout {
  return sanitizePaneLayout(value, WORKSPACE_PANE_POLICY, isSavedWorkspacePaneId)
}

/** Which diff the Changes pane shows: a side of the index, and one file or all of them. */
export interface ChangesView {
  readonly scope: DiffScope
  readonly path: string | null
}

export const DEFAULT_CHANGES_VIEW: ChangesView = { scope: 'unstaged', path: null }

type HiddenPanels = Readonly<Record<ShellSurface, ReadonlyArray<string>>>

interface WorkspaceViewState extends PaneLayoutMemory<WorkspacePaneId> {
  /** The sidebar's width in CSS pixels, for every surface on the shell. */
  readonly sidebarWidth: number
  readonly hiddenPanels: HiddenPanels
  /** The workspace view's open panel; null while its sidebar is collapsed. */
  readonly panel: WorkspacePanelId | null
  readonly lastPanel: WorkspacePanelId
  /** Never persisted: a scroll request is spent by the pane that answers it. */
  readonly reveal: PaneReveal<WorkspacePaneId> | null
  /** By workspace key. Not saved: a diff is read fresh each time the app starts. */
  readonly changesViews: Readonly<Record<string, ChangesView>>
  /** The folders open in the Files tree, by workspace key. Not saved. */
  readonly expandedDirectories: Readonly<Record<string, ReadonlyArray<string>>>
  /** The agent prompt's text, by workspace key. Not saved. */
  readonly agentDrafts: Readonly<Record<string, string>>

  readonly setSidebarWidth: (width: number) => void
  readonly setPanelHidden: (
    surface: ShellSurface,
    panels: ReadonlyArray<string>,
    panel: string,
    hide: boolean,
  ) => void
  readonly resetHiddenPanels: (surface: ShellSurface) => void
  /** Opens a panel, or collapses the sidebar when that panel is the open one. */
  readonly togglePanel: (panel: WorkspacePanelId) => void
  /** Opens a panel and leaves it open. */
  readonly showPanel: (panel: WorkspacePanelId) => void
  /** Collapses the sidebar, or reopens the panel it last showed. */
  readonly toggleSidebar: () => void

  /** Shows a pane, and with a target also asks that pane to scroll to it. */
  readonly openPane: (workspaceKey: string, pane: WorkspacePaneId, target: string | null) => void
  readonly selectPane: (workspaceKey: string, group: PaneGroupId, pane: WorkspacePaneId) => void
  readonly closePane: (workspaceKey: string, pane: WorkspacePaneId) => void
  readonly closeOtherPanes: (
    workspaceKey: string,
    group: PaneGroupId,
    pane: WorkspacePaneId,
  ) => void
  readonly closePanesToRight: (
    workspaceKey: string,
    group: PaneGroupId,
    pane: WorkspacePaneId,
  ) => void
  readonly focusGroup: (workspaceKey: string, group: PaneGroupId) => void
  readonly focusOtherGroup: (workspaceKey: string) => void
  readonly cyclePane: (workspaceKey: string, step: 1 | -1) => void
  readonly splitPane: (
    workspaceKey: string,
    pane: WorkspacePaneId,
    direction: SplitDirection,
  ) => void
  readonly movePane: (
    workspaceKey: string,
    pane: WorkspacePaneId,
    group: PaneGroupId,
    index: number,
  ) => void
  readonly movePaneToOtherGroup: (workspaceKey: string, pane: WorkspacePaneId) => void
  readonly closeSecondaryGroup: (workspaceKey: string) => void
  readonly setSplitRatio: (workspaceKey: string, ratio: number) => void
  readonly clearReveal: (nonce: number) => void

  readonly setChangesView: (workspaceKey: string, view: ChangesView) => void
  readonly toggleDirectory: (workspaceKey: string, directory: string) => void
  readonly setAgentDraft: (workspaceKey: string, text: string) => void
}

let revealNonce = 0

function arrange(
  state: WorkspaceViewState,
  workspaceKey: string,
  change: (layout: WorkspacePaneLayout) => WorkspacePaneLayout,
): WorkspaceViewState | PaneLayoutMemory<WorkspacePaneId> {
  const before = workspaceLayoutOf(state.layouts, workspaceKey)
  const after = change(before)
  // The same object back means nothing moved: no write, and no subscriber wakes.
  if (after === before) return state
  return rememberPaneLayout(
    state,
    workspaceKey,
    after,
    WORKSPACE_VIEW_MAX_FOLDERS,
    DEFAULT_WORKSPACE_LAYOUT,
  )
}

/** `fromEntries`, so a key that names an object member is stored as an own property. */
function withEntry<Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
  value: Value,
): Record<string, Value> {
  return Object.fromEntries([...Object.entries(record).filter(([id]) => id !== key), [key, value]])
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const list: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.length <= 64 && !list.includes(entry)) list.push(entry)
  }
  return list.slice(0, 16)
}

export const useWorkspaceViewStore = create<WorkspaceViewState>()(
  persist(
    (set) => ({
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      hiddenPanels: { heal: [], workspace: [] },
      panel: DEFAULT_PANEL,
      lastPanel: DEFAULT_PANEL,
      layouts: {},
      recent: [],
      reveal: null,
      changesViews: {},
      expandedDirectories: {},
      agentDrafts: {},

      setSidebarWidth: (width) =>
        set((state) => {
          const sidebarWidth = clampSidebarWidth(width)
          return sidebarWidth === state.sidebarWidth ? state : { sidebarWidth }
        }),
      setPanelHidden: (surface, panels, panel, hide) =>
        set((state) => ({
          hiddenPanels: {
            ...state.hiddenPanels,
            [surface]: withPanelHidden(panels, state.hiddenPanels[surface], panel, hide),
          },
        })),
      resetHiddenPanels: (surface) =>
        set((state) => ({ hiddenPanels: { ...state.hiddenPanels, [surface]: [] } })),
      togglePanel: (panel) =>
        set((state) => ({ panel: state.panel === panel ? null : panel, lastPanel: panel })),
      showPanel: (panel) =>
        set((state) => (state.panel === panel ? state : { panel, lastPanel: panel })),
      toggleSidebar: () =>
        set((state) =>
          state.panel === null
            ? { panel: state.lastPanel }
            : { panel: null, lastPanel: state.panel },
        ),

      openPane: (workspaceKey, pane, target) => {
        set((state) =>
          arrange(state, workspaceKey, (layout) => openPane(layout, pane, WORKSPACE_PANE_POLICY)),
        )
        if (target === null) return
        revealNonce += 1
        set({ reveal: { scope: workspaceKey, pane, target, nonce: revealNonce } })
      },
      selectPane: (workspaceKey, group, pane) =>
        set((state) => arrange(state, workspaceKey, (layout) => selectPane(layout, group, pane))),
      closePane: (workspaceKey, pane) =>
        set((state) =>
          arrange(state, workspaceKey, (layout) => closePane(layout, pane, WORKSPACE_PANE_POLICY)),
        ),
      closeOtherPanes: (workspaceKey, group, pane) =>
        set((state) =>
          arrange(state, workspaceKey, (layout) =>
            closeOtherPanes(layout, group, pane, WORKSPACE_PANE_POLICY),
          ),
        ),
      closePanesToRight: (workspaceKey, group, pane) =>
        set((state) =>
          arrange(state, workspaceKey, (layout) =>
            closePanesToRight(layout, group, pane, WORKSPACE_PANE_POLICY),
          ),
        ),
      focusGroup: (workspaceKey, group) =>
        set((state) => arrange(state, workspaceKey, (layout) => focusPaneGroup(layout, group))),
      focusOtherGroup: (workspaceKey) =>
        set((state) => arrange(state, workspaceKey, focusOtherPaneGroup)),
      cyclePane: (workspaceKey, step) =>
        set((state) => arrange(state, workspaceKey, (layout) => cyclePane(layout, step))),
      splitPane: (workspaceKey, pane, direction) =>
        set((state) =>
          arrange(state, workspaceKey, (layout) =>
            splitPane(layout, pane, direction, WORKSPACE_PANE_POLICY),
          ),
        ),
      movePane: (workspaceKey, pane, group, index) =>
        set((state) =>
          arrange(state, workspaceKey, (layout) =>
            movePane(layout, pane, group, index, WORKSPACE_PANE_POLICY),
          ),
        ),
      movePaneToOtherGroup: (workspaceKey, pane) =>
        set((state) =>
          arrange(state, workspaceKey, (layout) =>
            movePaneToOtherGroup(layout, pane, WORKSPACE_PANE_POLICY),
          ),
        ),
      closeSecondaryGroup: (workspaceKey) =>
        set((state) => arrange(state, workspaceKey, closeSecondaryPaneGroup)),
      setSplitRatio: (workspaceKey, ratio) =>
        set((state) => arrange(state, workspaceKey, (layout) => setPaneSplitRatio(layout, ratio))),
      clearReveal: (nonce) =>
        set((state) => (state.reveal?.nonce === nonce ? { reveal: null } : state)),

      setChangesView: (workspaceKey, view) =>
        set((state) => ({ changesViews: withEntry(state.changesViews, workspaceKey, view) })),
      toggleDirectory: (workspaceKey, directory) =>
        set((state) => {
          const open = Object.hasOwn(state.expandedDirectories, workspaceKey)
            ? (state.expandedDirectories[workspaceKey] ?? [])
            : []
          const next = open.includes(directory)
            ? open.filter((entry) => entry !== directory)
            : [...open, directory]
          return {
            expandedDirectories: withEntry(state.expandedDirectories, workspaceKey, next),
          }
        }),
      setAgentDraft: (workspaceKey, text) =>
        set((state) => ({ agentDrafts: withEntry(state.agentDrafts, workspaceKey, text) })),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.workspaceView)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({
        sidebarWidth: state.sidebarWidth,
        hiddenPanels: state.hiddenPanels,
        panel: state.panel,
        layouts: state.layouts,
        recent: state.recent,
      }),
      // Field by field: the saved value is a file on disk, and may come from another build.
      merge: (persisted, current) => {
        const savedPanel = field(persisted, 'panel')
        const panel =
          savedPanel === null ? null : isWorkspacePanelId(savedPanel) ? savedPanel : DEFAULT_PANEL
        const width = field(persisted, 'sidebarWidth')
        const hidden = field(persisted, 'hiddenPanels')
        return {
          ...current,
          ...sanitizePaneLayoutMemory(
            persisted,
            WORKSPACE_VIEW_MAX_FOLDERS,
            sanitizeWorkspaceLayout,
          ),
          sidebarWidth:
            typeof width === 'number' ? clampSidebarWidth(width) : SIDEBAR_DEFAULT_WIDTH,
          hiddenPanels: {
            heal: stringList(field(hidden, 'heal')),
            workspace: stringList(field(hidden, 'workspace')),
          },
          panel,
          lastPanel: panel ?? DEFAULT_PANEL,
        }
      },
    },
  ),
)

/** The layout a workspace draws; the shared default until the user arranges that folder. */
export function useWorkspaceLayout(workspaceKey: string): WorkspacePaneLayout {
  return useWorkspaceViewStore((state) => workspaceLayoutOf(state.layouts, workspaceKey))
}

export function useChangesView(workspaceKey: string): ChangesView {
  return useWorkspaceViewStore((state) =>
    Object.hasOwn(state.changesViews, workspaceKey)
      ? (state.changesViews[workspaceKey] ?? DEFAULT_CHANGES_VIEW)
      : DEFAULT_CHANGES_VIEW,
  )
}

const NO_DIRECTORIES: ReadonlyArray<string> = []

export function useExpandedDirectories(workspaceKey: string): ReadonlyArray<string> {
  return useWorkspaceViewStore((state) =>
    Object.hasOwn(state.expandedDirectories, workspaceKey)
      ? (state.expandedDirectories[workspaceKey] ?? NO_DIRECTORIES)
      : NO_DIRECTORIES,
  )
}
