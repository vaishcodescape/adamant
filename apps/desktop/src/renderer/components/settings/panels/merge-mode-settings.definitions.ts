import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/** Settings ▸ Merge mode: whether Adamant merges its own pull request. */
export const MERGE_MODE = defineSettingsSection('merge-mode', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Merge mode',
    description: 'Whether Adamant merges the pull request it opens, or leaves it for you.',
    keywords: ['merge', 'auto', 'manual', 'review', 'pull request', 'pr'],
  },
  merging: {
    kind: 'group',
    search: { anchor: 'merge-mode-merging' },
    label: 'Merging',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['automerge', 'auto-merge', 'approval', 'human in the loop'],
  },
  autoMerge: {
    kind: 'row',
    group: 'merging',
    search: { anchor: 'merge-mode-auto-merge' },
    label: 'Merge fixes automatically',
    description:
      'On: once the sandbox passes, Adamant merges its own pull request. Off: the pull request waits for your review. Saved to your account, so heals that start while this app is closed follow it too.',
    availableWhen: alwaysAvailable,
    keywords: ['auto merge', 'automatic', 'manual', 'review', 'sandbox', 'pull request', 'wait'],
  },
  // What the switch can never do, said beside it so "automatic" is not read
  // as "anything". A sentence with no control; it folds into the group.
  guardrails: {
    kind: 'row',
    group: 'merging',
    search: { anchor: 'merge-mode-guardrails' },
    label: 'What Adamant will and will not merge',
    description:
      'Only the pull request it opened for that heal, and only after a passing sandbox result. It never force-pushes and never merges anyone else’s work, in either mode.',
    availableWhen: alwaysAvailable,
    keywords: ['safety', 'guardrails', 'force push', 'sandbox', 'rules', 'limits'],
  },
})
