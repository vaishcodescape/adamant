// Ported from traycer clients/gui-app/src/lib/commands/use-command-items.ts (MIT). Bots, the
// composer, layout customize and the epic list belonged to dropped features. What remains is
// navigation, the heal and repository directory, actions, history is folded into actions,
// help and the theme source (pure, via `getAllItems`).
/**
 * React hook that aggregates items from every registered source
 * for the given `CommandContext`. Pure sources resolve through
 * `getAllItems`; React sources are consumed via their
 * `useItems(ctx)` hooks - each hook called explicitly here so the
 * rules of hooks are obvious to both React and eslint.
 */
import { useMemo } from 'react'
import { getAllItems } from '@/lib/commands/registry'
import { actionsSource } from '@/lib/commands/sources/actions.source'
import { directorySource } from '@/lib/commands/sources/directory.source'
import { helpSource } from '@/lib/commands/sources/help.source'
import { navigationSource } from '@/lib/commands/sources/navigation.source'
import { sessionSource } from '@/lib/commands/sources/session.source'
import { type CommandContext, type CommandItem } from '@/lib/commands/types'

export interface UseCommandItemsResult {
  readonly items: ReadonlyArray<CommandItem>
  readonly loading: boolean
}

export function useCommandItems(ctx: CommandContext): UseCommandItemsResult {
  const syncItems = useMemo(() => getAllItems(ctx), [ctx])
  const actionItems = actionsSource.useItems(ctx)
  const navItems = navigationSource.useItems(ctx)
  const directoryItems = directorySource.useItems(ctx)
  const sessionItems = sessionSource.useItems(ctx)
  const helpItems = helpSource.useItems(ctx)

  const items = useMemo<ReadonlyArray<CommandItem>>(
    () => [
      ...syncItems,
      ...actionItems,
      ...navItems,
      ...directoryItems,
      ...sessionItems,
      ...helpItems,
    ],
    [syncItems, actionItems, navItems, directoryItems, sessionItems, helpItems],
  )

  return { items, loading: false }
}
