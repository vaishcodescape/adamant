import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/**
 * Settings ▸ Repositories: the Adamant GitHub App and the repositories it is installed on. The
 * install itself happens on GitHub; this page opens it, and shows what the API knows afterwards.
 */
export const REPOSITORIES = defineSettingsSection('repositories', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Repositories',
    description:
      'The GitHub App that connects Adamant to your repositories, and where it is installed.',
    keywords: ['github', 'github app', 'connect', 'repo', 'organisation', 'organization', 'access'],
  },
  app: {
    kind: 'group',
    search: { anchor: 'repositories-github-app' },
    label: 'GitHub App',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['installation', 'permissions'],
  },
  status: {
    kind: 'row',
    group: 'app',
    search: { anchor: 'repositories-installation' },
    label: 'Installation',
    // Whether it is installed, and on how many repositories, is live copy in the row's status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['installed', 'not installed', 'connected', 'status', 'refresh'],
  },
  install: {
    kind: 'row',
    group: 'app',
    search: { anchor: 'repositories-install' },
    label: 'Install on GitHub',
    description:
      'Opens GitHub in your browser, where you choose the account and the repositories Adamant may work on. You can add or remove repositories there at any time.',
    availableWhen: alwaysAvailable,
    keywords: ['install', 'add repository', 'connect repository', 'authorize', 'browser'],
  },
  check: {
    kind: 'row',
    group: 'app',
    search: { anchor: 'repositories-check' },
    label: 'Check a repository',
    description:
      'Asks the Adamant API whether the GitHub App is installed on one repository. Useful right after an install, when the repository has not appeared below yet.',
    availableWhen: alwaysAvailable,
    keywords: ['verify', 'is it installed', 'owner/name', 'missing repository'],
  },
  connected: {
    kind: 'group',
    search: { anchor: 'repositories-connected' },
    label: 'Connected repositories',
    description: 'Every repository the GitHub App is installed on, with its default branch.',
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['list', 'default branch', 'main', 'which repositories'],
  },
})
