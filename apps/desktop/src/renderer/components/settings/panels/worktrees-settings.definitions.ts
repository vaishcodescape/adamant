import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/** Settings ▸ Worktrees: the folders worktrees are made from, and every worktree of each. */
export const WORKTREES = defineSettingsSection('worktrees', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Worktrees',
    description: 'The git worktrees local agent work runs in, and how they are cleaned up.',
    keywords: ['git', 'worktree', 'branch', 'cleanup', 'delete', 'disk', 'checkout'],
  },
  folders: {
    kind: 'group',
    search: { anchor: 'worktrees-folders' },
    label: 'Folders',
    description: 'The repository folders worktrees are created from.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['repository', 'repo', 'workspace', 'add folder', 'remove from list', 'reveal'],
  },
  // One card per folder, and none until a folder is added, so there is no element a search
  // result could promise to land on: its words fold into the page instead.
  worktrees: {
    kind: 'group',
    search: { contributesTo: 'page' },
    label: 'Worktrees in a folder',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['clean', 'changes', 'missing', 'locked', 'external', 'remove worktree', 'refresh'],
  },
})
