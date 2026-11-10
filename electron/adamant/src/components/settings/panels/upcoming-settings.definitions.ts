import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/**
 * The four sections whose pages arrive with later tickets. Each has a page
 * entry and one card, so the rail's row lands somewhere and search finds the
 * page by the words a user would reach for.
 */
export const PROVIDERS = defineSettingsSection('providers', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Providers',
    description: 'The coding agents on this computer that local agent work runs through.',
    keywords: ['claude', 'codex', 'cursor', 'cli', 'model', 'account', 'usage limits', 'login'],
  },
  upcoming: {
    kind: 'group',
    search: { anchor: 'providers-upcoming' },
    label: 'Coding agents',
    description:
      'Claude Code, Codex and Cursor: detection, sign-in state, default model and effort, and usage limits.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['profiles', 'rate limits', 'effort', 'harness'],
  },
})

export const SHELL = defineSettingsSection('shell', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Variables & shells',
    description: 'The shell terminals open with, and the environment they start in.',
    keywords: ['terminal', 'shell', 'zsh', 'bash', 'environment', 'variables', 'env', 'path'],
  },
  upcoming: {
    kind: 'group',
    search: { anchor: 'shell-upcoming' },
    label: 'Shell and environment',
    description:
      'Shell program, startup flags, the effective command, and environment variables for terminals.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['login shell', 'console', 'pty'],
  },
})

export const WORKTREES = defineSettingsSection('worktrees', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Worktrees',
    description: 'The git worktrees local agent work runs in, and how they are cleaned up.',
    keywords: ['git', 'worktree', 'branch', 'cleanup', 'delete', 'disk', 'checkout'],
  },
  upcoming: {
    kind: 'group',
    search: { anchor: 'worktrees-upcoming' },
    label: 'Managed worktrees',
    description:
      'Every worktree under ~/.adamant/worktrees grouped by repository, with safety tiers, bulk delete and the cleanup policy.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['landed', 'orphaned', 'sweep', 'policy'],
  },
})

export const NOTIFICATIONS = defineSettingsSection('notifications', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Notifications',
    description: 'Which heal events notify you, in the app and from the operating system.',
    keywords: ['alerts', 'notify', 'badge', 'sound', 'review', 'merged', 'failed'],
  },
  upcoming: {
    kind: 'group',
    search: { anchor: 'notifications-upcoming' },
    label: 'Heal notifications',
    description:
      'A pull request that needs review, a heal that failed or gave up, and a pull request that merged.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['os notifications', 'dock badge', 'needs you'],
  },
})
