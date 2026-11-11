/**
 * One flat row per `chord`-kind action in `ACTION_META`. Runs as
 * a React source so rebinding a chord in the settings UI updates
 * the palette's shortcut column live; the items themselves still
 * dispatch through `dispatchAction` via `runCommandItem`, so the
 * keybinding registry remains the single source of truth for the
 * action's behavior.
 *
 * Skips:
 *   - `digit`-kind actions (modifier-only chords resolved at runtime);
 *   - `app.palette.open` (the opener itself would loop);
 *   - actions this app cannot run (`isActionAvailable`);
 *   - `app.home.open` while the Home tab setting is off;
 *   - `app.tabs.vertical.collapse` while the tabs are at the top;
 *   - back/forward while this window has no history stack.
 */
import { useMemo } from 'react'
import { useTabStripPlacement } from '@/components/layout/tabs/use-tab-strip-placement'
import {
  ACTION_IDS,
  ACTION_META,
  isActionAvailable,
  isPaneActionId,
  PANE_ACTION_SURFACES,
  type ActionId,
  type PaneActionId,
  type ActionMeta,
} from '@/lib/keybindings/actions'
import { type ChordString } from '@/lib/keybindings/chord'
import {
  type CommandContext,
  type CommandItem,
  type ReactCommandSource,
} from '@/lib/commands/types'
import { isHomeTabEnabled } from '@/stores/layout/layout-store'
import { isHealPath } from '@/stores/tabs/kinds/heal'
import { isWorkspacePath } from '@/stores/tabs/kinds/workspace'
import { useKeybindingStore } from '@/stores/settings/keybinding-store'

export const actionsSource: ReactCommandSource = {
  id: 'actions',
  useItems: (ctx: CommandContext) => {
    const bindings = useKeybindingStore((state) => state.bindings)
    const homeTabEnabled = isHomeTabEnabled()
    const placement = useTabStripPlacement()
    const stripCollapsible = placement !== 'top'
    const historyNav = ctx.router.isHistoryNavAvailable()
    return useMemo<ReadonlyArray<CommandItem>>(() => {
      const items: Array<CommandItem> = []
      for (const id of ACTION_IDS) {
        const meta = ACTION_META[id]
        if (!isPaletteEligible(meta, homeTabEnabled, stripCollapsible)) continue
        if ((id === 'nav.back' || id === 'nav.forward') && !historyNav) continue
        if (isPaneActionId(id) && !paneActionShown(id, ctx.pathname)) continue
        items.push(buildActionItem(meta, bindings[id] ?? null))
      }
      return items
    }, [bindings, ctx.pathname, historyNav, homeTabEnabled, stripCollapsible])
  },
}

/**
 * A pane action is listed only where it acts: on a heal or a workspace, and of those only on
 * the one it belongs to (a heal has no terminal, a workspace no sandbox).
 */
function paneActionShown(id: PaneActionId, pathname: string): boolean {
  const surface = isHealPath(pathname) ? 'heal' : isWorkspacePath(pathname) ? 'workspace' : null
  if (surface === null) return false
  const where = PANE_ACTION_SURFACES[id]
  return where === 'any' || where === surface
}

function isPaletteEligible(
  meta: ActionMeta,
  homeTabEnabled: boolean,
  stripCollapsible: boolean,
): boolean {
  if (meta.kind !== 'chord') return false
  if (!isActionAvailable(meta.id)) return false
  if (meta.id === 'app.home.open' && !homeTabEnabled) return false
  if (meta.id === 'app.tabs.vertical.collapse' && !stripCollapsible) return false
  if (meta.id === 'app.palette.open') return false
  return true
}

/** Other words a person may type for an action, beyond its label. */
const ACTION_SYNONYMS: Partial<Record<ActionId, ReadonlyArray<string>>> = {
  'epic.new': ['new', 'heal', 'repair', 'task'],
  'app.history.open': ['heals', 'runs', 'tasks'],
  'app.tabs.vertical.collapse': ['sidebar', 'rail'],
  'pane.sidebar.toggle': ['sidebar', 'rail', 'panel'],
  'pane.open.changes': ['diff', 'git'],
  'pane.open.files': ['file tree', 'explorer'],
  'pane.split.right': ['split', 'side by side'],
}

function buildActionItem(meta: ActionMeta, shortcut: ChordString | null): CommandItem {
  const actionId: ActionId = meta.id
  return {
    id: `action:${actionId}`,
    label: meta.label,
    description: meta.description,
    keywords: [meta.category, ...(ACTION_SYNONYMS[actionId] ?? [])],
    group: 'actions',
    scope: 'actions',
    shortcut,
    actionId,
    subpage: null,
    // Never reached from the palette: `runCommandItem` short-circuits to
    // `dispatchAction` whenever `actionId !== null`.
    run: () => undefined,
  }
}
