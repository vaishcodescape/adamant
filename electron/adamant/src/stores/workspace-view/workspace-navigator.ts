// Changes and Files share one sidebar. A workspace opens onto both, the way a combined
// panel keeps the two lists you move through in one look. The other panels still take
// the sidebar alone. Pure, so the rail's click and the saved fold are tested without the DOM.
import { type WorkspacePanelId } from '@/stores/workspace-view/workspace-panes'

/** Top to bottom in the shared sidebar. */
export const NAVIGATOR_PANEL_IDS = ['changes', 'files'] as const
export type NavigatorPanelId = (typeof NAVIGATOR_PANEL_IDS)[number]

/** Changes' share of the two sections. Files takes the rest. */
export const NAVIGATOR_DEFAULT_RATIO = 0.36
export const NAVIGATOR_MIN_RATIO = 0.18
export const NAVIGATOR_MAX_RATIO = 0.72

export function isNavigatorPanel(value: string): value is NavigatorPanelId {
  return NAVIGATOR_PANEL_IDS.some((panel) => panel === value)
}

/** The navigator sections the rail still shows. Hiding one leaves the other on its own. */
export function navigatorMembers(hidden: ReadonlyArray<string>): NavigatorPanelId[] {
  return NAVIGATOR_PANEL_IDS.filter((panel) => !hidden.includes(panel))
}

/** True when the open panel is one of a pair the sidebar is drawing together. */
export function sidebarShowsNavigator(
  panel: WorkspacePanelId | null,
  hidden: ReadonlyArray<string>,
): boolean {
  return panel !== null && isNavigatorPanel(panel) && navigatorMembers(hidden).length > 1
}

/**
 * An icon stays lit while its panel is on screen. In the shared sidebar that is both
 * Changes and Files, so clicking either one collapses it, the same as clicking the
 * single open panel.
 */
export function railSelectsPanel(
  open: WorkspacePanelId | null,
  candidate: WorkspacePanelId,
  hidden: ReadonlyArray<string>,
): boolean {
  if (open === null) return false
  if (open === candidate) return true
  return sidebarShowsNavigator(open, hidden) && isNavigatorPanel(candidate)
}

/** The panel after a rail click: null collapses the sidebar. */
export function panelAfterRailClick(
  open: WorkspacePanelId | null,
  clicked: WorkspacePanelId,
  hidden: ReadonlyArray<string>,
): WorkspacePanelId | null {
  return railSelectsPanel(open, clicked, hidden) ? null : clicked
}

/**
 * Folds or unfolds one section. The same list comes back when nothing changed, so a
 * show that only needed the section open does not write.
 */
export function withSectionCollapsed(
  collapsed: ReadonlyArray<NavigatorPanelId>,
  section: NavigatorPanelId,
  collapse: boolean,
): ReadonlyArray<NavigatorPanelId> {
  const has = collapsed.includes(section)
  if (!collapse) return has ? collapsed.filter((id) => id !== section) : collapsed
  return has ? collapsed : [...collapsed, section]
}

export function clampNavigatorRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return NAVIGATOR_DEFAULT_RATIO
  const clamped = Math.min(NAVIGATOR_MAX_RATIO, Math.max(NAVIGATOR_MIN_RATIO, ratio))
  return Math.round(clamped * 1000) / 1000
}
