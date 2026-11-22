// What a heal's view remembers: the sidebar panel the rail has open, and each run's canvas
// layout. The layout rules are the workspace shell's (`pane-layout.ts`); this file binds them to
// a heal's four fixed panes, of which the transcript is the anchor.
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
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
  type PaneGroup,
  type PaneGroupId,
  type PaneLayout,
  type PaneLayoutMemory,
  type PanePolicy,
  type SplitDirection,
} from '@/stores/workspace-view/pane-layout'

/** The sidebar panels the rail switches between. */
// `deploy` is offered only for a CD heal; the surface leaves it off the rail for the others.
export const HEAL_PANEL_IDS = [
  'timeline',
  'changes',
  'sandbox',
  'pull-request',
  'deploy',
  'sharing',
] as const
export type HealPanelId = (typeof HEAL_PANEL_IDS)[number]

/** The panes the canvas can show as tabs. */
export const HEAL_PANE_IDS = ['transcript', 'changes', 'sandbox', 'pull-request'] as const
export type HealPaneId = (typeof HEAL_PANE_IDS)[number]

export type HealGroupId = PaneGroupId
export type HealPaneGroup = PaneGroup<HealPaneId>
export type HealPaneLayout = PaneLayout<HealPaneId>
export type HealLayoutMemory = PaneLayoutMemory<HealPaneId>

// Enough for every heal anyone keeps arranged; older ones reopen in the default layout.
export const HEAL_VIEW_MAX_RUNS = 50

/** The transcript is the heal itself; every other pane is a view opened beside it. */
export const HEAL_PANE_POLICY: PanePolicy<HealPaneId> = {
  anchor: 'transcript',
  // Each pane is its own kind: a heal never has two of one.
  kindOf: (pane) => pane,
}

export const DEFAULT_HEAL_LAYOUT: HealPaneLayout = defaultPaneLayout(HEAL_PANE_POLICY.anchor)

const DEFAULT_PANEL: HealPanelId = 'timeline'

export function isClosableHealPane(pane: HealPaneId): boolean {
  return pane !== HEAL_PANE_POLICY.anchor
}

/** Shows a pane: where it is already open, or as a new tab in the focused group. */
export function openHealPane(layout: HealPaneLayout, pane: HealPaneId): HealPaneLayout {
  return openPane(layout, pane, HEAL_PANE_POLICY)
}

/** Closes a tab. Closing the second group's last tab closes the group with it. */
export function closeHealPane(layout: HealPaneLayout, pane: HealPaneId): HealPaneLayout {
  return closePane(layout, pane, HEAL_PANE_POLICY)
}

/** Splitting moves the first group's showing tab, and the transcript never moves. */
export function canSplitHealPane(layout: HealPaneLayout): boolean {
  return isClosableHealPane(layout.primary.active)
}

/**
 * Moves the first group's active tab into the group on its right, creating that group if the
 * canvas is not split yet. Two groups is the limit, so a second split joins the existing one.
 */
export function splitHealPaneRight(layout: HealPaneLayout): HealPaneLayout {
  return splitPane(layout, layout.primary.active, 'row', HEAL_PANE_POLICY)
}

export function setHealSplitRatio(layout: HealPaneLayout, ratio: number): HealPaneLayout {
  return setPaneSplitRatio(layout, ratio)
}

/** A run's layout, or the default. */
export function healLayoutOf(
  layouts: Readonly<Record<string, HealPaneLayout>>,
  runId: string,
): HealPaneLayout {
  return paneLayoutOf(layouts, runId, DEFAULT_HEAL_LAYOUT)
}

function isPaneId(value: unknown): value is HealPaneId {
  return HEAL_PANE_IDS.some((pane) => pane === value)
}

function isPanelId(value: unknown): value is HealPanelId {
  return HEAL_PANEL_IDS.some((panel) => panel === value)
}

/**
 * A layout read back from disk, made valid: only known panes, each open once, the transcript in
 * the first group, and a ratio inside its range. Storage from another build cannot break a heal.
 */
export function sanitizeHealLayout(value: unknown): HealPaneLayout {
  return sanitizePaneLayout(value, HEAL_PANE_POLICY, isPaneId)
}

/** A one-shot request to bring something into view inside a pane: a stage group, a file. */
export interface HealReveal {
  readonly runId: string
  readonly pane: HealPaneId
  readonly target: string
  readonly nonce: number
}

interface HealViewState extends HealLayoutMemory {
  /** The sidebar panel the rail has open; null while the sidebar is collapsed. */
  readonly panel: HealPanelId | null
  /** The panel to reopen when the sidebar is toggled back. Not saved. */
  readonly lastPanel: HealPanelId
  /** Never persisted: a scroll request is spent by the pane that answers it. */
  readonly reveal: HealReveal | null
  /** Opens a panel, or collapses the sidebar when that panel is the open one. */
  readonly togglePanel: (panel: HealPanelId) => void
  /** Collapses the sidebar, or reopens the panel it last showed. */
  readonly toggleSidebar: () => void
  /** Shows a pane, and with a target also asks that pane to scroll to it. */
  readonly openPane: (runId: string, pane: HealPaneId, target: string | null) => void
  readonly selectPane: (runId: string, group: HealGroupId, pane: HealPaneId) => void
  readonly closePane: (runId: string, pane: HealPaneId) => void
  readonly closeOtherPanes: (runId: string, group: HealGroupId, pane: HealPaneId) => void
  readonly closePanesToRight: (runId: string, group: HealGroupId, pane: HealPaneId) => void
  readonly focusGroup: (runId: string, group: HealGroupId) => void
  readonly focusOtherGroup: (runId: string) => void
  readonly cyclePane: (runId: string, step: 1 | -1) => void
  readonly splitRight: (runId: string) => void
  readonly splitPane: (runId: string, pane: HealPaneId, direction: SplitDirection) => void
  readonly movePane: (runId: string, pane: HealPaneId, group: HealGroupId, index: number) => void
  readonly movePaneToOtherGroup: (runId: string, pane: HealPaneId) => void
  readonly closeSecondaryGroup: (runId: string) => void
  readonly setSplitRatio: (runId: string, ratio: number) => void
  readonly clearReveal: (nonce: number) => void
}

let revealNonce = 0

function arrange(
  state: HealViewState,
  runId: string,
  change: (layout: HealPaneLayout) => HealPaneLayout,
): HealViewState | HealLayoutMemory {
  const before = healLayoutOf(state.layouts, runId)
  const after = change(before)
  // The same object back means nothing moved: no write, and no subscriber wakes.
  if (after === before) return state
  return rememberPaneLayout(state, runId, after, HEAL_VIEW_MAX_RUNS, DEFAULT_HEAL_LAYOUT)
}

export const useHealViewStore = create<HealViewState>()(
  persist(
    (set) => ({
      panel: DEFAULT_PANEL,
      lastPanel: DEFAULT_PANEL,
      layouts: {},
      recent: [],
      reveal: null,
      togglePanel: (panel) =>
        set((state) => ({ panel: state.panel === panel ? null : panel, lastPanel: panel })),
      toggleSidebar: () =>
        set((state) =>
          state.panel === null
            ? { panel: state.lastPanel }
            : { panel: null, lastPanel: state.panel },
        ),
      openPane: (runId, pane, target) => {
        set((state) => arrange(state, runId, (layout) => openHealPane(layout, pane)))
        if (target === null) return
        revealNonce += 1
        set({ reveal: { runId, pane, target, nonce: revealNonce } })
      },
      selectPane: (runId, group, pane) =>
        set((state) => arrange(state, runId, (layout) => selectPane(layout, group, pane))),
      closePane: (runId, pane) =>
        set((state) => arrange(state, runId, (layout) => closeHealPane(layout, pane))),
      closeOtherPanes: (runId, group, pane) =>
        set((state) =>
          arrange(state, runId, (layout) => closeOtherPanes(layout, group, pane, HEAL_PANE_POLICY)),
        ),
      closePanesToRight: (runId, group, pane) =>
        set((state) =>
          arrange(state, runId, (layout) =>
            closePanesToRight(layout, group, pane, HEAL_PANE_POLICY),
          ),
        ),
      focusGroup: (runId, group) =>
        set((state) => arrange(state, runId, (layout) => focusPaneGroup(layout, group))),
      focusOtherGroup: (runId) => set((state) => arrange(state, runId, focusOtherPaneGroup)),
      cyclePane: (runId, step) =>
        set((state) => arrange(state, runId, (layout) => cyclePane(layout, step))),
      splitRight: (runId) => set((state) => arrange(state, runId, splitHealPaneRight)),
      splitPane: (runId, pane, direction) =>
        set((state) =>
          arrange(state, runId, (layout) => splitPane(layout, pane, direction, HEAL_PANE_POLICY)),
        ),
      movePane: (runId, pane, group, index) =>
        set((state) =>
          arrange(state, runId, (layout) => movePane(layout, pane, group, index, HEAL_PANE_POLICY)),
        ),
      movePaneToOtherGroup: (runId, pane) =>
        set((state) =>
          arrange(state, runId, (layout) => movePaneToOtherGroup(layout, pane, HEAL_PANE_POLICY)),
        ),
      closeSecondaryGroup: (runId) =>
        set((state) => arrange(state, runId, closeSecondaryPaneGroup)),
      setSplitRatio: (runId, ratio) =>
        set((state) => arrange(state, runId, (layout) => setHealSplitRatio(layout, ratio))),
      clearReveal: (nonce) =>
        set((state) => (state.reveal?.nonce === nonce ? { reveal: null } : state)),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.healView)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({
        panel: state.panel,
        layouts: state.layouts,
        recent: state.recent,
      }),
      // Field by field, so a record from another build or a hand-edited file cannot put an
      // unknown pane, an empty group or an out-of-range ratio in the store.
      merge: (persisted, current) => {
        const saved: unknown =
          persisted !== null && typeof persisted === 'object'
            ? Reflect.get(persisted, 'panel')
            : undefined
        const panel = saved === null ? null : isPanelId(saved) ? saved : DEFAULT_PANEL
        return {
          ...current,
          ...sanitizePaneLayoutMemory(persisted, HEAL_VIEW_MAX_RUNS, sanitizeHealLayout),
          panel,
          lastPanel: panel ?? DEFAULT_PANEL,
        }
      },
    },
  ),
)

/** The layout a heal draws; the shared default until the user arranges that heal. */
export function useHealLayout(runId: string): HealPaneLayout {
  return useHealViewStore((state) => healLayoutOf(state.layouts, runId))
}
