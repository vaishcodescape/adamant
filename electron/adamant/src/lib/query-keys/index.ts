import { type DataSource } from '@/lib/api/data-client'

/**
 * Central query key builders. Run data is keyed by its source so the demo session and a live
 * account never read each other's cache.
 */
export const queryKeys = {
  authStatus: () => ['auth', 'status'] as const,
  appInfo: () => ['app', 'info'] as const,
  apiHealth: () => ['app', 'api-health'] as const,
  resourceUsage: () => ['app', 'resource-usage'] as const,
  logTail: () => ['app', 'log-tail'] as const,
  detectedProviders: () => ['providers', 'detected'] as const,
  providerUsage: () => ['providers', 'usage'] as const,
  providerProfiles: () => ['providers', 'profiles'] as const,
  providerModels: (providerId: string, profileId: string | null) =>
    ['providers', 'models', providerId, profileId ?? 'terminal'] as const,
  avatar: (userId: string) => ['auth', 'avatar', userId] as const,
  workspaces: () => ['workspaces', 'list'] as const,
  worktrees: () => ['workspaces', 'worktrees'] as const,
  runs: (source: DataSource) => ['runs', source, 'list'] as const,
  run: (source: DataSource, runId: string) => ['runs', source, 'detail', runId] as const,
  repositories: (source: DataSource) => ['repositories', source, 'list'] as const,
  settings: (source: DataSource) => ['settings', source] as const,
}

export const mutationKeys = {
  startGithubSignIn: () => ['mutation', 'auth', 'start-github'] as const,
  cancelSignIn: () => ['mutation', 'auth', 'cancel'] as const,
  signOut: () => ['mutation', 'auth', 'sign-out'] as const,
  setAutoMerge: () => ['mutation', 'settings', 'set-auto-merge'] as const,
  createRun: () => ['mutation', 'runs', 'create'] as const,
  addWorkspace: () => ['mutation', 'workspaces', 'add'] as const,
  removeWorkspace: () => ['mutation', 'workspaces', 'remove'] as const,
  createWorktree: () => ['mutation', 'worktrees', 'create'] as const,
  removeWorktree: () => ['mutation', 'worktrees', 'remove'] as const,
}
