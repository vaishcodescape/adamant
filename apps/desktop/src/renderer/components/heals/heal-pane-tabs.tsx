import { HEAL_PANE_META } from '@/components/heals/heal-panels'
import { type PaneDescriptor, type PaneOpenerItem } from '@/components/workspace-shell/shell-types'
import { type PaneActionId } from '@/lib/keybindings/actions'
import { useKeybindingStore } from '@/stores/settings/keybinding-store'
import { HEAL_PANE_IDS, useHealViewStore, type HealPaneId } from '@/stores/heals/heal-view-store'

/** How a heal's pane reads as a tab: one of four fixed words, each with its panel's icon. */
export function describeHealPane(pane: HealPaneId): PaneDescriptor {
  const meta = HEAL_PANE_META[pane]
  return { title: meta.title, icon: meta.icon, detail: null }
}

const OPEN_ACTION: Readonly<Record<HealPaneId, PaneActionId>> = {
  transcript: 'pane.open.transcript',
  changes: 'pane.open.changes',
  sandbox: 'pane.open.sandbox',
  'pull-request': 'pane.open.pull-request',
}

/** The rows of a heal's "+" menu: its four panes, each with the chord that opens it. */
export function useHealPaneOpener(runId: string): ReadonlyArray<PaneOpenerItem> {
  const bindings = useKeybindingStore((state) => state.bindings)
  const openPane = useHealViewStore((state) => state.openPane)
  return HEAL_PANE_IDS.map((pane) => ({
    id: pane,
    label: HEAL_PANE_META[pane].title,
    icon: HEAL_PANE_META[pane].icon,
    shortcut: bindings[OPEN_ACTION[pane]] ?? null,
    disabledReason: null,
    onSelect: () => openPane(runId, pane, null),
  }))
}
