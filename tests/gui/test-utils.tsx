import { type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { type AdamantApi } from '@adamant/desktop-contract'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeProvider } from '@/providers/theme-provider'

export function createMockBridge(overrides: Partial<AdamantApi> = {}): AdamantApi {
  const base: Partial<AdamantApi> = {
    getAppInfo: vi.fn(async () => ({
      name: 'Adamant',
      version: '0.1.0-test',
      platform: 'win32',
      arch: 'x64',
      isPackaged: false,
      versions: { electron: '34.0.0', chrome: '132.0', node: '24.0', v8: '13.0' },
    })),
    getLocalSettings: vi.fn(async () => ({})),
    setLocalSetting: vi.fn(async () => {}),
    checkApiHealth: vi.fn(async () => ({
      ok: true,
      latencyMs: 12,
      error: null,
      checkedAt: new Date().toISOString(),
    })),
    getResourceUsage: vi.fn(async () => ({
      processCount: 1,
      cpuPercent: 1,
      memoryBytes: 1024,
      processes: [],
      system: {
        cpuCount: 8,
        totalMemoryBytes: 16_384,
        freeMemoryBytes: 8192,
      },
    })),
    setPreventSleep: vi.fn(async () => {}),
    onSystemWake: vi.fn(() => () => {}),
    getHardwareAcceleration: vi.fn(async () => ({ saved: true, active: true })),
    setHardwareAcceleration: vi.fn(async (enabled) => ({ saved: enabled, active: true })),
    getLogTail: vi.fn(async () => ({ path: 'adamant.log', lines: [] })),
    revealLogFile: vi.fn(async () => {}),
    detectProviders: vi.fn(async () => []),
    listShells: vi.fn(async () => []),
    getAppIcon: vi.fn(async () => 'steel' as const),
    setAppIcon: vi.fn(async (id) => id),
    requestMicrophone: vi.fn(async () => false),
    transcribeVoice: vi.fn(async () => ''),
    getAuthStatus: vi.fn(async () => ({
      state: 'signed-out' as const,
      apiUrl: 'http://localhost:8787',
    })),
    startGithubSignIn: vi.fn(async () => ({
      state: 'pending' as const,
      apiUrl: 'http://localhost:8787',
      userCode: 'ABCD-1234',
      verificationUrl: 'https://github.com/login/device',
    })),
    cancelSignIn: vi.fn(async () => ({
      state: 'signed-out' as const,
      apiUrl: 'http://localhost:8787',
    })),
    signOut: vi.fn(async () => ({
      state: 'signed-out' as const,
      apiUrl: 'http://localhost:8787',
    })),
    onAuthChanged: vi.fn(() => () => {}),
    getAvatar: vi.fn(async () => null),
    listRuns: vi.fn(async () => []),
    listRepositories: vi.fn(async () => []),
    listHealModels: vi.fn(async () => [
      {
        provider: 'codex' as const,
        label: 'Codex',
        transport: 'api' as const,
        available: true,
        models: [
          {
            id: 'gpt-5',
            label: 'GPT-5',
            efforts: ['low' as const, 'medium' as const, 'high' as const],
          },
        ],
      },
    ]),
    getSettings: vi.fn(async () => ({ autoMerge: false })),
    setAutoMerge: vi.fn(async (autoMerge) => ({ autoMerge })),
    subscribeActivity: vi.fn(() => () => {}),
    setChromeColors: vi.fn(async () => {}),
    getProviderUsage: vi.fn(async () => []),
    listSlashCommands: vi.fn(async () => []),
    listProviderModels: vi.fn(async (providerId, profileId) => ({
      providerId,
      profileId,
      models: [],
      error: null,
    })),
    listProviderProfiles: vi.fn(async () => ({
      profiles: [],
      selected: { codex: null, claude: null, cursor: null, openrouter: null },
    })),
    onProviderProfilesChanged: vi.fn(() => () => {}),
    listWorkspaces: vi.fn(async () => []),
    listWorktrees: vi.fn(async () => ({ root: '/wt', groups: [] })),
    listTerminals: vi.fn(async () => []),
    onTerminalData: vi.fn(() => () => {}),
    onTerminalsChanged: vi.fn(() => () => {}),
    listBrowserTabs: vi.fn(async () => []),
    onBrowserTabsChanged: vi.fn(() => () => {}),
    onBrowserTabOpened: vi.fn(() => () => {}),
    onWorkspaceFilesChanged: vi.fn(() => () => {}),
    onAgentApproval: vi.fn(() => () => {}),
    onNotificationActivated: vi.fn(() => () => {}),
    setTrayState: vi.fn(async () => {}),
    onTrayCommand: vi.fn(() => () => {}),
    listRepositoryHealSettings: vi.fn(async () => []),
    getGithubInstall: vi.fn(async () => ({
      available: true,
      appSlug: 'adamant',
      reason: null,
    })),
    listGithubAccountRepos: vi.fn(async () => ({
      source: 'gh' as const,
      repos: [],
      connectedError: null,
    })),
    listLocalRepositories: vi.fn(async () => []),
    listLocalWorkflows: vi.fn(async () => []),
    ...overrides,
  }

  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop as keyof AdamantApi]
      return vi.fn(async () => undefined)
    },
  }) as AdamantApi
}

export function installMockBridge(overrides: Partial<AdamantApi> = {}): AdamantApi {
  const bridge = createMockBridge(overrides)
  ;(window as unknown as { adamant?: AdamantApi }).adamant = bridge
  return bridge
}

export function renderWithProviders(
  ui: ReactNode,
  options: { route?: string; bridge?: Partial<AdamantApi> } = {},
) {
  const bridge = installMockBridge(options.bridge)
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  })

  const rootRoute = createRootRoute({
    component: () => <>{ui}</>,
  })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => <>{ui}</>,
  })
  const catchAll = createRoute({
    getParentRoute: () => rootRoute,
    path: '/$splat',
    component: () => <>{ui}</>,
  })

  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, catchAll]),
    history: createMemoryHistory({ initialEntries: [options.route ?? '/'] }),
    defaultPreload: false,
  })

  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )

  return { ...rendered, bridge, queryClient, router }
}
