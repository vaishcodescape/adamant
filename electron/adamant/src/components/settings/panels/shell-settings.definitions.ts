import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/**
 * Settings ▸ Shell and environment: the shell new terminals start, what it is started with, and
 * the extra variables every new terminal gets. A terminal that is already open keeps what it
 * started with.
 */
export const SHELL = defineSettingsSection('shell', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Shell and environment',
    description:
      'The shell new terminals start, what it is started with, and extra environment variables.',
    keywords: ['terminal', 'console', 'pty', 'zsh', 'bash', 'fish', 'powershell', 'command line'],
  },
  terminalShell: {
    kind: 'group',
    search: { anchor: 'shell-terminal-shell' },
    label: 'Terminal shell',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['new terminals', 'effective command'],
  },
  program: {
    kind: 'row',
    group: 'terminalShell',
    search: { anchor: 'shell-program' },
    label: 'Shell program',
    description:
      'The shell new terminals start. System default is your login shell, whichever one that is.',
    availableWhen: alwaysAvailable,
    keywords: ['login shell', 'system default', 'detected shells', 'which shell'],
  },
  args: {
    kind: 'row',
    group: 'terminalShell',
    search: { anchor: 'shell-startup-arguments' },
    label: 'Startup arguments',
    // Which arguments apply is live copy in the row's status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['flags', 'arguments', 'args', 'login', 'interactive', '-l', '-i', 'profile'],
  },
  environment: {
    kind: 'group',
    search: { anchor: 'shell-environment' },
    label: 'Environment variables',
    description: 'Extra variables set in every new terminal, on top of your own environment.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['env', 'variables', 'path', 'proxy', 'export', 'name', 'value', 'add a variable'],
  },
})
