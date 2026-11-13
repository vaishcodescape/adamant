// Local folders and their worktrees in the palette, each opening its workspace tab.
import { useMemo } from 'react'
import { type Workspace, type WorkspaceWorktrees } from '@adamant/desktop-contract'
import { useWorkspacesQuery, useWorktreesQuery } from '@/hooks/api/use-workspaces'
import {
  type CommandContext,
  type CommandItem,
  type ReactCommandSource,
} from '@/lib/commands/types'
import { workspaceTabIntent } from '@/lib/tab-navigation/intents'
import { workspacePathname } from '@/stores/tabs/kinds/workspace'
import {
  EMPTY_WORKSPACE_KEY,
  pathBaseName,
  workspaceKeyOf,
} from '@/stores/workspace-view/workspace-panes'

const NO_WORKSPACES: ReadonlyArray<Workspace> = []
const NO_GROUPS: ReadonlyArray<WorkspaceWorktrees> = []

function openItem(
  id: string,
  label: string,
  description: string | null,
  keywords: ReadonlyArray<string>,
  workspaceKey: string,
): CommandItem {
  return {
    id: `workspace:${id}`,
    label,
    description,
    keywords: ['workspace', 'folder', 'open', ...keywords],
    group: 'navigation',
    scope: 'actions',
    shortcut: null,
    actionId: null,
    hint: 'Workspace',
    run: (ctx) => ctx.router.navigateToTabIntent(workspaceTabIntent(workspaceKey)),
    subpage: null,
  }
}

export const workspacesSource: ReactCommandSource = {
  id: 'workspaces',
  useItems: (ctx: CommandContext) => {
    const workspaces = useWorkspacesQuery().data ?? NO_WORKSPACES
    // Not read for the palette: a listing runs git in every worktree. What is cached is used.
    const groups = useWorktreesQuery({ enabled: false }).data?.groups ?? NO_GROUPS
    return useMemo<ReadonlyArray<CommandItem>>(() => {
      if (workspaces.length === 0) {
        return ctx.pathname === workspacePathname(EMPTY_WORKSPACE_KEY)
          ? []
          : [
              openItem(
                'none',
                'Open workspace',
                'Add a folder to work in it here.',
                [],
                EMPTY_WORKSPACE_KEY,
              ),
            ]
      }
      const items: CommandItem[] = []
      for (const workspace of workspaces) {
        const key = workspaceKeyOf(workspace.path)
        if (ctx.pathname !== workspacePathname(key)) {
          items.push(
            openItem(
              key,
              `Open workspace: ${workspace.name}`,
              workspace.remote ?? workspace.path,
              [workspace.name.toLowerCase(), workspace.branch ?? ''],
              key,
            ),
          )
        }
        const group = groups.find((entry) => entry.workspace.path === workspace.path)
        for (const worktree of group?.worktrees ?? []) {
          if (worktree.isMain || worktree.prunable) continue
          const worktreeKey = workspaceKeyOf(worktree.path)
          if (ctx.pathname === workspacePathname(worktreeKey)) continue
          const name = worktree.branch ?? pathBaseName(worktree.path)
          items.push(
            openItem(
              worktreeKey,
              `Open worktree: ${name}`,
              `${workspace.name} · ${worktree.path}`,
              ['worktree', name.toLowerCase(), workspace.name.toLowerCase()],
              worktreeKey,
            ),
          )
        }
      }
      return items
    }, [ctx.pathname, workspaces, groups])
  },
}
