import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/**
 * Settings ▸ Providers: one page per coding-agent CLI. Every row is drawn for whichever provider
 * the rail has picked, so each has an element to land on whatever the selection is.
 */
export const PROVIDERS = defineSettingsSection('providers', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Providers',
    description: 'Coding agents and model providers for local repository work.',
    keywords: [
      'claude',
      'claude code',
      'codex',
      'cursor',
      'cli',
      'coding agent',
      'harness',
      'openrouter',
    ],
  },
  // The switch sits in the provider's header, beside its name, and carries this anchor there.
  enabled: {
    kind: 'row',
    group: null,
    search: { anchor: 'providers-enabled' },
    label: 'Enabled',
    description:
      'Off: the provider leaves the model picker and the status bar. Nothing about the CLI itself changes.',
    availableWhen: alwaysAvailable,
    keywords: ['enable', 'disable', 'turn off', 'hide provider', 'on', 'off'],
  },
  cli: {
    kind: 'group',
    search: { anchor: 'providers-cli' },
    label: 'Command line tool',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['binary', 'executable', 'path', 'install'],
  },
  detected: {
    kind: 'row',
    group: 'cli',
    search: { anchor: 'providers-detected' },
    label: 'On this computer',
    // Where it was found, or that it was not, is live copy in the row's status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['found', 'not found', 'installed', 'not installed', 'detected', 'where', 'location'],
  },
  accounts: {
    kind: 'group',
    search: { anchor: 'providers-accounts' },
    label: 'Accounts',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [
      'account',
      'accounts',
      'profile',
      'subscription',
      'sign in',
      'login',
      'api key',
      'switch account',
      'terminal account',
    ],
  },
  defaults: {
    kind: 'group',
    search: { anchor: 'providers-defaults' },
    label: 'Defaults for agent prompts',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['composer', 'model picker', 'agent mode'],
  },
  model: {
    kind: 'row',
    group: 'defaults',
    search: { anchor: 'providers-default-model' },
    label: 'Default model',
    description:
      'The model an agent prompt asks this provider for. It is the same choice the composer’s model chip shows.',
    availableWhen: alwaysAvailable,
    keywords: ['model', 'opus', 'sonnet', 'haiku', 'alias'],
  },
  effort: {
    kind: 'row',
    group: 'defaults',
    search: { anchor: 'providers-default-effort' },
    label: 'Effort',
    description: 'How hard the model works on a prompt. One level, shared by every provider.',
    availableWhen: alwaysAvailable,
    keywords: ['reasoning', 'thinking', 'low', 'medium', 'high'],
  },
  access: {
    kind: 'row',
    group: 'defaults',
    search: { anchor: 'providers-default-access' },
    label: 'Access mode',
    description:
      'How much a local agent may do without asking. One mode, shared by every provider.',
    availableWhen: alwaysAvailable,
    keywords: ['permissions', 'supervised', 'auto-accept edits', 'full access', 'approval'],
  },
  usage: {
    kind: 'group',
    search: { anchor: 'providers-usage' },
    label: 'Usage',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['rate limits', 'usage limits', 'tokens', 'quota'],
  },
  statusBar: {
    kind: 'row',
    group: 'usage',
    search: { anchor: 'providers-show-in-status-bar' },
    label: 'Show in status bar',
    description: 'Draws this provider’s usage reading in the status bar.',
    availableWhen: alwaysAvailable,
    keywords: ['status bar', 'hide', 'reading', 'segment'],
  },
  reading: {
    kind: 'row',
    group: 'usage',
    search: { anchor: 'providers-usage-reading' },
    label: 'Usage reading',
    // What the CLI recorded is live copy in the row's status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['5h limit', 'weekly limit', 'resets', 'tokens today', 'local reading'],
  },
})
