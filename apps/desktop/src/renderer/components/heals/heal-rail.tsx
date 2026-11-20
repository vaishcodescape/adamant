import { type ReactNode } from 'react'
import { HEAL_PANEL_META } from '@/components/heals/heal-panels'
import { ShellRail } from '@/components/workspace-shell/shell-rail'
import { type ShellPanel } from '@/components/workspace-shell/shell-types'
import { HEAL_PANEL_IDS, type HealPanelId } from '@/stores/heals/heal-view-store'

interface HealRailProps {
  /** The surface's `useId`, which scopes the ids the rail and the sidebar share. */
  readonly scopeId: string
  /** The panel the sidebar shows; null while the sidebar is collapsed. */
  readonly activePanel: HealPanelId | null
  /** The panels this heal offers, in rail order. */
  readonly panels: ReadonlyArray<HealPanelId>
  /** How many things a panel lists, drawn on its icon. Zero and absent draw nothing. */
  readonly counts: Readonly<Partial<Record<HealPanelId, number>>>
  /** Clicked a panel's icon: the owner opens it, or collapses the sidebar if it is the open one. */
  readonly onSelect: (panel: HealPanelId) => void
  /** A sidebar is open beside the rail. See `ShellRail`. */
  readonly dividesSidebar: boolean
}

/** A heal's panels as the shell's rail draws them. */
export function healShellPanels(
  counts: Readonly<Partial<Record<HealPanelId, number>>>,
  panels: ReadonlyArray<HealPanelId> = HEAL_PANEL_IDS,
): ReadonlyArray<ShellPanel<HealPanelId>> {
  return panels.map((id) => ({
    id,
    title: HEAL_PANEL_META[id].title,
    icon: HEAL_PANEL_META[id].icon,
    count: counts[id] ?? 0,
  }))
}

/** The heal's rail: the workspace shell's, over a heal's panels. */
export function HealRail(props: HealRailProps): ReactNode {
  return (
    <ShellRail
      scopeId={props.scopeId}
      testId="heal"
      label="Heal panels"
      surface="heal"
      panels={healShellPanels(props.counts, props.panels)}
      activePanel={props.activePanel}
      onSelect={props.onSelect}
      dividesSidebar={props.dividesSidebar}
    />
  )
}
