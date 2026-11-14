import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/**
 * Settings ▸ Healing: every connected repository's automatic-healing switch and daily limit, so
 * many repositories on one model provider do not spend its tokens unattended.
 */
export const HEALING = defineSettingsSection('healing', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Healing',
    description:
      'Which repositories heal failed CI/CD runs on their own, and how many heals each may start a day.',
    keywords: ['heal', 'healing', 'automatic', 'tokens', 'budget', 'limit', 'cost', 'ci', 'cd'],
  },
  repositories: {
    kind: 'group',
    search: { anchor: 'healing-repositories' },
    label: 'Repositories',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['switch', 'on', 'off', 'daily limit', 'heals per day'],
  },
  stopAll: {
    kind: 'row',
    group: 'repositories',
    search: { anchor: 'healing-stop-all' },
    label: 'Stop all automatic healing',
    description:
      'Switches healing off on every repository you manage. Heals already running finish; no new ones start until you switch a repository back on.',
    availableWhen: alwaysAvailable,
    keywords: ['stop', 'pause', 'disable', 'all', 'tokens'],
  },
})
