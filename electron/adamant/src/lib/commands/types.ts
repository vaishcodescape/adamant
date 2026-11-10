// Ported from traycer clients/gui-app/src/lib/commands/types.ts (MIT). Artifact, agent and file-tree
// row metadata belonged to the in-pane opener (dropped: canvas, files, diffs). Adamant's rows are
// flat: a label, an optional badge, and either an action id or a run function.
/**
 * Framework-free command-palette type definitions. The keybinding
 * module owns keyboard dispatch; this module owns the palette's data
 * shape so sources, the registry, and the dispatcher never import
 * React and stay unit-testable.
 */
import { type ActionId } from '@/lib/keybindings/actions'
import { type ChordString } from '@/lib/keybindings/chord'
import { type KeybindingRouter } from '@/lib/keybindings/dispatch'

/**
 * Scopes narrow the palette to a subset of items. A leading prefix
 * character in the input (`>`, `#`, `?` - see `./scopes.ts`)
 * activates a scope; `null` means "show everything".
 */
export type CommandScope = 'actions' | 'heals' | 'help'

/**
 * Groups map 1:1 to the visual buckets rendered in the palette list.
 * Source authors pick one of these for every item they emit; the
 * renderer groups results by this field.
 */
export type CommandGroupId =
  'pinned' | 'recents' | 'actions' | 'navigation' | 'heals' | 'repositories' | 'theme' | 'help'

/**
 * Runtime context a source sees when asked to emit its items. Built
 * fresh on every palette open / query change so sources stay pure.
 */
export interface CommandContext {
  readonly pathname: string
  readonly router: KeybindingRouter
  /** The strip tab whose route is the current pathname, when one is open. */
  readonly activeTabId: string | null
}

/**
 * One selectable row in the palette. Sources emit these; the
 * dispatcher runs them. Any item whose `actionId !== null` routes
 * through `dispatchAction(id, router)` so shortcuts and the palette
 * never get out of sync - the single source of truth for what the
 * action does stays inside `src/lib/keybindings/`.
 *
 * Items whose `subpage !== null` push a new cmdk page onto the
 * palette's internal stack on select; `run` is ignored in that
 * case.
 */
export interface CommandItem {
  readonly id: string
  readonly label: string
  readonly description: string | null
  readonly keywords: ReadonlyArray<string>
  readonly group: CommandGroupId
  readonly scope: CommandScope
  readonly shortcut: ChordString | null
  readonly actionId: ActionId | null
  readonly run: CommandRun
  readonly subpage: CommandSubpage | null
  /**
   * Trailing muted text on a root row. Optional so plain rows omit it
   * rather than carrying a no-op `null`.
   */
  readonly hint?: string
  /**
   * Trailing context text, rendered by sub-pages as a badge. On a settings
   * section it is the group the rail would have headed ("Application",
   * "Account"), because this list has none of those headings.
   */
  readonly statusBadge?: string
  /** Prevent selection in cmdk while retaining the row as contextual feedback. */
  readonly disabled?: boolean
  /** Keep the current picker mounted for an inline action such as Retry. */
  readonly keepOpen?: boolean
}

/**
 * Named sub-page description - the palette pushes this onto its
 * stack when a subpage-bearing item is selected, then renders only
 * this page's items until the user backs out (Esc pops one level).
 *
 * `useItems` is a hook (same rules as `ReactCommandSource.useItems`)
 * so sub-page content can reactively track store state.
 */
export interface CommandSubpage {
  readonly id: string
  readonly title: string
  readonly useItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>
}

/**
 * Item handler. Synchronous or asynchronous; the dispatcher awaits
 * the returned promise (if any) before closing the palette and
 * recording the use.
 */
export type CommandRun = (ctx: CommandContext) => void | Promise<void>

/**
 * A source plugs into the registry by exporting a `CommandSource`.
 * Pure sources are synchronous and framework-free - they cannot
 * call React hooks. Use `ReactCommandSource` when items depend on
 * data only available through a hook (TanStack Query, store
 * subscriptions, etc).
 */
export interface CommandSource {
  readonly id: string
  readonly getItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>
}

/**
 * A React-aware source. `useItems` is a hook - follows the rules of
 * hooks, must always be called unconditionally. The registry lists
 * these separately so the palette aggregator can call each hook
 * exactly once per render.
 */
export interface ReactCommandSource {
  readonly id: string
  readonly useItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>
}
