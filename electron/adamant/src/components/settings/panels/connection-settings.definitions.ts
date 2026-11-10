import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/** Settings ▸ Connection: which Adamant API this app talks to, and whether it answers. */
export const CONNECTION = defineSettingsSection('connection', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Connection',
    description: 'The Adamant API this app talks to, and whether it is answering.',
    keywords: ['api', 'server', 'backend', 'network', 'offline', 'status'],
  },
  api: {
    kind: 'group',
    search: { anchor: 'connection-api' },
    label: 'Adamant API',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['endpoint', 'origin', 'url', 'host'],
  },
  origin: {
    kind: 'row',
    group: 'api',
    search: { anchor: 'connection-api-origin' },
    label: 'API origin',
    description:
      'Set ADAMANT_API_URL before launch to change it. It must be https, or http on this computer only, because the session token is sent to it.',
    availableWhen: alwaysAvailable,
    keywords: ['ADAMANT_API_URL', 'environment variable', 'url', 'origin', 'localhost', 'endpoint'],
  },
  health: {
    kind: 'row',
    group: 'api',
    search: { anchor: 'connection-health' },
    label: 'Health check',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['health', 'ping', 'latency', 'reachable', 'unreachable', 'down', 'check'],
  },
  activity: {
    kind: 'row',
    group: 'api',
    search: { anchor: 'connection-last-activity' },
    label: 'Last activity event',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['activity', 'stream', 'events', 'sse', 'live', 'worker', 'heartbeat'],
  },
})
