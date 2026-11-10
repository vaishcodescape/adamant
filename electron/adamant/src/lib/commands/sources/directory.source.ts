// Heals and repositories in the palette. Traycer listed epics here; a heal is one run and a
// repository is the group those runs belong to. Both come from the directory the query cache
// copies into, so the palette can list them without a hook into TanStack Query.
import { useMemo } from 'react'
import { healTabIntent, repositoryTabIntent } from '@/lib/tab-navigation/intents'
import {
  type CommandContext,
  type CommandItem,
  type ReactCommandSource,
} from '@/lib/commands/types'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'

export const directorySource: ReactCommandSource = {
  id: 'directory',
  useItems: (ctx: CommandContext) => {
    const order = useHealDirectoryStore((state) => state.order)
    const heals = useHealDirectoryStore((state) => state.heals)
    const repositories = useHealDirectoryStore((state) => state.repositories)
    return useMemo<ReadonlyArray<CommandItem>>(() => {
      const items: Array<CommandItem> = []
      for (const runId of order) {
        const heal = heals[runId]
        if (heal === undefined) continue
        if (ctx.pathname === `/heals/${encodeURIComponent(heal.runId)}`) continue
        items.push({
          id: `heal:${heal.runId}`,
          label: heal.title,
          description: null,
          keywords: ['heal', 'run', heal.sourceSha, heal.title.toLowerCase()],
          group: 'heals',
          scope: 'heals',
          shortcut: null,
          actionId: null,
          run: (context) => context.router.navigateToTabIntent(healTabIntent(heal.runId)),
          subpage: null,
        })
      }
      for (const repo of Object.values(repositories)) {
        if (ctx.pathname === `/repositories/${encodeURIComponent(repo.id)}`) continue
        items.push({
          id: `repo:${repo.id}`,
          label: `${repo.owner}/${repo.name}`,
          description: null,
          keywords: ['repository', 'repo', repo.name.toLowerCase(), repo.owner.toLowerCase()],
          group: 'repositories',
          scope: 'heals',
          shortcut: null,
          actionId: null,
          run: (context) => context.router.navigateToTabIntent(repositoryTabIntent(repo.id)),
          subpage: null,
        })
      }
      return items
    }, [ctx.pathname, heals, order, repositories])
  },
}
