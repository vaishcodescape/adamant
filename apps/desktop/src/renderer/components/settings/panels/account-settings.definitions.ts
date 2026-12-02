import { alwaysAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/** Settings ▸ Account: who this window acts for, and how its session is kept. */
export const ACCOUNT = defineSettingsSection('account', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Account',
    description: 'The account this app acts for, and the session it holds.',
    keywords: ['profile', 'user', 'login', 'github', 'identity'],
  },
  identity: {
    kind: 'group',
    search: { anchor: 'account-identity' },
    label: 'Signed in',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['who am i', 'username', 'me'],
  },
  user: {
    kind: 'row',
    group: 'identity',
    search: { anchor: 'account-user' },
    label: 'User',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['username', 'name', 'handle'],
  },
  email: {
    kind: 'row',
    group: 'identity',
    // Drawn only when the account has an address, which no shell can promise.
    search: { contributesTo: 'user' },
    label: 'Email',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['mail', 'address'],
  },
  providers: {
    kind: 'row',
    group: 'identity',
    search: { anchor: 'account-linked-providers' },
    label: 'Linked sign-in providers',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['github', 'google', 'oauth', 'linked', 'connected accounts'],
  },
  session: {
    kind: 'group',
    search: { anchor: 'account-session' },
    label: 'Session',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['token', 'security', 'keychain'],
  },
  sessionKind: {
    kind: 'row',
    group: 'session',
    search: { anchor: 'account-session-kind' },
    label: 'Session',
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ['live', 'api'],
  },
  token: {
    kind: 'row',
    group: 'session',
    search: { anchor: 'account-session-token' },
    label: 'Session token',
    description:
      'The session token stays in the desktop app, encrypted by the OS. It is never shown here and never reaches this window.',
    availableWhen: alwaysAvailable,
    keywords: ['token', 'credential', 'keychain', 'encrypted', 'safe storage', 'secret'],
  },
  signOut: {
    kind: 'row',
    group: 'session',
    search: { anchor: 'account-sign-out' },
    label: 'Sign out',
    description:
      'Removes the session from this computer. Heals already running keep running on the Adamant API.',
    availableWhen: alwaysAvailable,
    keywords: ['log out', 'logout', 'leave', 'disconnect'],
  },
  data: {
    kind: 'group',
    search: { anchor: 'account-data' },
    label: 'Your data',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['delete', 'erase', 'privacy', 'llm', 'prompts'],
  },
  deleteAccount: {
    kind: 'row',
    group: 'data',
    search: { anchor: 'account-delete' },
    label: 'Delete account',
    description:
      'Deletes this account and the prompts, model output, usage, and provider keys Adamant stored for it.',
    availableWhen: alwaysAvailable,
    keywords: ['delete account', 'erase data', 'remove account', 'privacy', 'llm data'],
  },
})
