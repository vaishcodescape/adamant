// Ported from traycer clients/gui-app/src/components/settings/panels/general-settings.definitions.ts
// (MIT), pruned to the rows Adamant draws: when you quit, the worktree branch prefix and prevent
// sleep. Chat and composer, agent roles, feedback, auto-archive, bots and local data rows belong
// to features that are not ported.
import { alwaysAvailable, isPreventSleepRowAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

export const GENERAL = defineSettingsSection('general', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'General',
    description: 'App behavior and how local agent work is set up.',
    keywords: ['preferences', 'options', 'misc'],
  },
  // One group for everything about running agents, as in Traycer: each row is
  // gated on its own, and the branch prefix is drawn in every shell, so the
  // group never renders empty.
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
})
