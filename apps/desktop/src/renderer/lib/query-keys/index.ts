/**
 * Central query key builders. Sign-out drops an account's runs, repositories and settings by the
 * first segment of these keys, so another account never reads them.
 */
export const queryKeys = {
  authStatus: () => ['auth', 'status'] as const,
  appInfo: () => ['app', 'info'] as const,
  apiHealth: () => ['app', 'api-health'] as const,
  resourceUsage: () => ['app', 'resource-usage'] as const,
  hardwareAcceleration: () => ['app', 'hardware-acceleration'] as const,
  logTail: () => ['app', 'log-tail'] as const,
  detectedProviders: () => ['providers', 'detected'] as const,
  providerUsage: () => ['providers', 'usage'] as const,
  slashCommands: (provider: string, folder: string | null) =>
    ['agent', 'slash-commands', provider, folder ?? ''] as const,
  providerProfiles: () => ['providers', 'profiles'] as const,
  providerModels: (providerId: string, profileId: string | null) =>
    ['providers', 'models', providerId, profileId ?? 'terminal'] as const,
  avatar: (userId: string) => ['auth', 'avatar', userId] as const,
  workspaces: () => ['workspaces', 'list'] as const,
  worktrees: () => ['workspaces', 'worktrees'] as const,
  runsPrefix: () => ['runs'] as const,
  runs: () => ['runs', 'list'] as const,
  runsPage: (filterKey: string) => ['runs', 'page', filterKey] as const,
  run: (runId: string) => ['runs', 'detail', runId] as const,
  repositories: () => ['repositories', 'list'] as const,
  settings: () => ['settings'] as const,
}

/** First key segment of every query whose answer belongs to the signed-in account. Sign-out drops them all. */
export const accountQueryRoots = [
  'runs',
  'repositories',
  'settings',
  'repository-heal-policy',
  'repository-heal-policies',
  'repository-activity',
  'repository-commit',
  'repository-pull-request',
] as const

export const mutationKeys = {
  startGithubSignIn: () => ['mutation', 'auth', 'start-github'] as const,
  cancelSignIn: () => ['mutation', 'auth', 'cancel'] as const,
  signOut: () => ['mutation', 'auth', 'sign-out'] as const,
  deleteAccount: () => ['mutation', 'auth', 'delete-account'] as const,
  setAutoMerge: () => ['mutation', 'settings', 'set-auto-merge'] as const,
  createRun: () => ['mutation', 'runs', 'create'] as const,
  addWorkspace: () => ['mutation', 'workspaces', 'add'] as const,
  removeWorkspace: () => ['mutation', 'workspaces', 'remove'] as const,
  createWorktree: () => ['mutation', 'worktrees', 'create'] as const,
  removeWorktree: () => ['mutation', 'worktrees', 'remove'] as const,
}
