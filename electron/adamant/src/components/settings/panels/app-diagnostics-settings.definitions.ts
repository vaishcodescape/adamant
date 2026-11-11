import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

export const APP_DIAGNOSTICS = defineSettingsSection('app-diagnostics', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Diagnostics',
    description: 'The desktop app’s own log, and the CPU, memory and processes it is using.',
    keywords: ['logs', 'debug', 'troubleshoot', 'verbose', 'renderer', 'app', 'support'],
  },
  logDetail: {
    kind: 'group',
    search: { anchor: 'app-diagnostics-log-detail' },
    label: 'Log detail',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['log file', 'log tail', 'debug', 'logging', 'show log file'],
  },
  memory: {
    kind: 'group',
    search: { anchor: 'app-diagnostics-memory' },
    label: 'Memory',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['heap', 'ram', 'leak', 'usage', 'snapshot'],
  },
})
