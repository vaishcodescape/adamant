import {
  alwaysAvailable,
  isDesktopRowAvailable,
  isPreventSleepRowAvailable,
} from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

export const GENERAL = defineSettingsSection('general', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'General',
    description: 'App behavior and how local agent work is set up.',
    keywords: ['preferences', 'options', 'misc'],
  },
  // One group for everything about running agents: each row is gated on its
  // own, and the branch prefix is drawn in every shell, so the group never
  // renders empty.
  agents: {
    kind: 'group',
    search: { anchor: 'general-agents' },
    label: 'Agents',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['activity', 'background', 'running heals', 'worktrees'],
  },
  // A status row with no control: there is nothing to choose, because heals
  // run on the Adamant API and not on this computer. The sentence is the
  // answer to the question the row's name asks.
  whenYouQuit: {
    kind: 'row',
    group: 'agents',
    search: { anchor: 'general-when-you-quit' },
    label: 'When you quit Adamant',
    description:
      'Heals keep running on the Adamant API after you quit. Nothing local needs to stay open, and the next launch picks up where they are.',
    availableWhen: alwaysAvailable,
    keywords: ['quit', 'background', 'keep running', 'close', 'exit', 'hosted'],
  },
  // Its sentence embeds a live preview of the next branch name, so the row
  // passes it as a `status` and the keywords carry the vocabulary.
  branchPrefix: {
    kind: 'row',
    group: 'agents',
    search: { anchor: 'general-branch-prefix' },
    label: 'Worktree branch prefix',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['branch', 'naming', 'prefix', 'git', 'worktree', 'checkout'],
  },
  preventSleep: {
    kind: 'row',
    group: 'agents',
    search: { anchor: 'general-prevent-sleep' },
    label: 'Prevent sleep while running',
    description:
      'Keep the computer awake while a heal is running, so this window keeps following it when you step away.',
    availableWhen: isPreventSleepRowAvailable,
    keywords: ['sleep', 'idle', 'keep awake', 'caffeinate', 'power', 'screensaver', 'suspend'],
  },
  // How the app uses this computer. Desktop only: a browser tab draws with the browser's GPU.
  performance: {
    kind: 'group',
    search: { anchor: 'general-performance' },
    label: 'Performance',
    description: null,
    breadcrumb: null,
    availableWhen: isDesktopRowAvailable,
    keywords: ['gpu', 'graphics', 'rendering', 'battery', 'memory'],
  },
  hardwareAcceleration: {
    kind: 'row',
    group: 'performance',
    search: { anchor: 'general-hardware-acceleration' },
    label: 'Hardware acceleration',
    description:
      'Draw the app with the graphics card. Turn it off only if the window flickers, shows blank areas or crashes; drawing then falls to the processor and uses more battery. Takes effect when Adamant restarts.',
    availableWhen: isDesktopRowAvailable,
    keywords: ['gpu', 'graphics', 'acceleration', 'flicker', 'blank', 'rendering', 'driver'],
  },
  // The saved stores are main's, so the group and its one row exist only with main behind the
  // window. Gated together: a danger card with no row in it would be a heading over nothing.
  dangerZone: {
    kind: 'group',
    search: { anchor: 'general-danger-zone' },
    label: 'Danger zone',
    description: null,
    breadcrumb: null,
    availableWhen: isDesktopRowAvailable,
    keywords: ['reset', 'destructive'],
  },
  localState: {
    kind: 'row',
    group: 'dangerZone',
    search: { anchor: 'general-local-app-state' },
    label: 'Local app state',
    description:
      'Resets this app on this computer: open tabs and layout, settings, themes, keybindings, and which heals were read or announced. You stay signed in, and nothing on the Adamant API or on GitHub changes.',
    availableWhen: isDesktopRowAvailable,
    keywords: [
      'clear',
      'reset',
      'wipe',
      'factory',
      'defaults',
      'start over',
      'cache',
      'local data',
    ],
  },
})
