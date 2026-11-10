// Ported from traycer clients/gui-app/src/lib/commands/registry.ts (MIT). The opener source
// belonged to the in-pane opener (dropped: canvas). Theme is the one pure source left;
// navigation, heals, actions and help are React sources called from `use-command-items`.
/**
 * Explicit source registration. Sources split into two kinds:
 *
 *   - `SOURCES` - framework-free `getItems(ctx)`. Called from both
 *     React and non-React code paths. Synchronous.
 *   - React sources - each `useItems(ctx)` is a hook. Called
 *     from `useCommandItems` under the rules of hooks.
 */
import { type CommandContext, type CommandItem, type CommandSource } from '@/lib/commands/types'
import { themeSource } from '@/lib/commands/sources/theme.source'

const SOURCES: ReadonlyArray<CommandSource> = [themeSource]

/**
 * Every pure source's items for the given context, flattened into
 * a single array in registration order. React-backed sources are
 * NOT included - call them from `useCommandItems`.
 */
export function getAllItems(ctx: CommandContext): ReadonlyArray<CommandItem> {
  return SOURCES.flatMap((source) => source.getItems(ctx))
}
