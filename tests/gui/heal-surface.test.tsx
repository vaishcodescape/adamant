import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { HealSurface } from '@/components/heals/heal-surface'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { useHealViewStore } from '@/stores/heals/heal-view-store'
import { renderWithProviders } from './test-utils'

const signedInUser = {
  state: 'signed-in' as const,
  apiUrl: 'http://localhost:8787',
  user: {
    id: 'u1',
    username: 'github_madhav',
    name: 'Madhav',
    email: null,
    providers: ['github'],
  },
}

describe('GUI: HealSurface lifecycle rendering and controls', () => {
  it('renders run header, timeline, diagnosis/patch details, and stop action for an active heal', async () => {
    const stopRun = vi.fn(async () => ({
      id: 'run-1',
      repositoryId: 'repo-1',
      sourceSha: 'abc1234567890',
      targetBranch: 'main',
      status: 'aborted' as const,
      version: 2,
      createdAt: '2026-11-29T10:00:00Z',
      updatedAt: '2026-11-29T10:02:00Z',
    }))
    const user = userEvent.setup()

    renderWithProviders(<HealSurface runId="run-1" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        listRepositories: vi.fn(async () => [
          {
            id: 'repo-1',
            owner: 'madhav',
            name: 'demo-app',
            defaultBranch: 'main',
          },
        ]),
        getRun: vi.fn(async () => ({
          run: {
            id: 'run-1',
            repositoryId: 'repo-1',
            sourceSha: 'abc1234567890',
            targetBranch: 'main',
            status: 'running' as const,
            version: 1,
            createdAt: '2026-11-29T10:00:00Z',
            updatedAt: '2026-11-29T10:01:00Z',
          },
          auditEvents: [
            {
              id: 'ev-1',
              runId: 'run-1',
              eventType: 'run.resumed',
              payload: {},
              actorUserId: null,
              createdAt: '2026-11-29T10:00:10Z',
            },
          ],
          sandboxResults: [],
          prPublication: null,
          latestPatch: null,
        })),
        stopRun,
      },
    })

    await waitFor(() => {
      expect(screen.getByTestId('heal-header')).toBeInTheDocument()
      expect(screen.getByTestId('heal-pipeline')).toBeInTheDocument()
      expect(screen.getByText(/abc1234/)).toBeInTheDocument()
      expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
    })

    // Stopping goes through the supervision panel: Cancel, then confirm.
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel run' }))
    await waitFor(() => {
      expect(stopRun).toHaveBeenCalledWith('run-1', { expectedVersion: 1 })
    })
  })

  it('renders error notice when getRun fails while signed in', async () => {
    renderWithProviders(<HealSurface runId="missing-run" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        getRun: vi.fn(async () => {
          throw new Error('Run not found')
        }),
      },
    })

    await waitFor(() => {
      expect(screen.getAllByText(/not found|could not|failed/i).length).toBeGreaterThan(0)
    })
  })

  it('shows a merge in progress and links the workflow at the failing commit', async () => {
    useHealDirectoryStore.setState({
      repositories: {
        'repo-1': {
          id: 'repo-1',
          owner: 'madhav',
          name: 'demo-app',
          defaultBranch: 'main',
          color: '#888',
        },
      },
    })
    useHealViewStore.setState({ panel: 'timeline' })
    const user = userEvent.setup()
    const run = {
      id: 'run-cd',
      repositoryId: 'repo-1',
      sourceSha: 'abc1234567890',
      targetBranch: 'main',
      status: 'awaiting_hitl' as const,
      kind: 'cd' as const,
      version: 3,
      createdAt: '2026-11-29T10:00:00Z',
      updatedAt: '2026-11-29T10:05:00Z',
    }
    const retrieved = {
      id: 'ev-retrieved',
      runId: 'run-cd',
      eventType: 'run.retrieved',
      payload: {
        environment: 'production',
        workflowPath: '.github/workflows/deploy prod.yml',
        workflowName: 'Deploy',
      },
      actorUserId: null,
      createdAt: '2026-11-29T10:00:05Z',
    }
    const opened = {
      id: 'ev-pr',
      runId: 'run-cd',
      eventType: 'run.pr_opened',
      payload: { prUrl: 'https://github.com/madhav/demo-app/pull/12', prNumber: 12 },
      actorUserId: null,
      createdAt: '2026-11-29T10:02:00Z',
    }

    renderWithProviders(<HealSurface runId="run-cd" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        getRun: vi.fn(async () => ({
          run: { ...run, status: 'publishing' as const },
          auditEvents: [retrieved, opened],
          sandboxResults: [],
          prPublication: null,
          latestPatch: null,
        })),
      },
    })

    await user.click(await screen.findByTestId('heal-rail-deploy'))
    expect(await screen.findByTestId('heal-deploy-panel')).toBeInTheDocument()
    expect(screen.getAllByText('Merging').length).toBeGreaterThan(0)
    expect(screen.queryByText('Needs your review')).not.toBeInTheDocument()
    const workflow = screen.getByRole('link', { name: 'Open the workflow file on GitHub' })
    expect(workflow.getAttribute('href')).toContain(
      'blob/abc1234567890/.github/workflows/deploy%20prod.yml',
    )
  })

  it('does not call a failed merge a review, and a failed deploy stays failing', async () => {
    useHealDirectoryStore.setState({
      repositories: {
        'repo-1': {
          id: 'repo-1',
          owner: 'madhav',
          name: 'demo-app',
          defaultBranch: 'main',
          color: '#888',
        },
      },
    })
    useHealViewStore.setState({ panel: 'deploy' })
    const base = {
      id: 'ev',
      runId: 'run-cd-2',
      actorUserId: null,
      createdAt: '2026-11-29T10:00:05Z',
    }
    renderWithProviders(<HealSurface runId="run-cd-2" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        getRun: vi.fn(async () => ({
          run: {
            id: 'run-cd-2',
            repositoryId: 'repo-1',
            sourceSha: 'abc1234567890',
            targetBranch: 'main',
            status: 'awaiting_hitl' as const,
            kind: 'cd' as const,
            version: 4,
            createdAt: '2026-11-29T10:00:00Z',
            updatedAt: '2026-11-29T10:06:00Z',
          },
          auditEvents: [
            {
              ...base,
              id: 'retrieved',
              eventType: 'run.retrieved',
              payload: { environment: 'production', workflowPath: '.github/workflows/deploy.yml' },
            },
            {
              ...base,
              id: 'pr',
              eventType: 'run.pr_opened',
              payload: { prUrl: 'https://github.com/madhav/demo-app/pull/12', prNumber: 12 },
              createdAt: '2026-11-29T10:02:00Z',
            },
            {
              ...base,
              id: 'merge',
              eventType: 'run.merge_failed',
              payload: { error: 'The base branch moved' },
              createdAt: '2026-11-29T10:04:00Z',
            },
          ],
          sandboxResults: [],
          prPublication: null,
          latestPatch: null,
        })),
      },
    })

    expect((await screen.findAllByText('Merge failed')).length).toBeGreaterThan(0)
    expect(screen.getByText('The base branch moved')).toBeInTheDocument()
    expect(screen.queryByText('Needs your review')).not.toBeInTheDocument()
  })

  it('keeps a deploy that failed again as still failing', async () => {
    useHealViewStore.setState({ panel: 'deploy' })
    renderWithProviders(<HealSurface runId="run-cd-3" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        getRun: vi.fn(async () => ({
          run: {
            id: 'run-cd-3',
            repositoryId: 'repo-1',
            sourceSha: 'abc1234567890',
            targetBranch: 'main',
            status: 'succeeded' as const,
            kind: 'cd' as const,
            version: 5,
            createdAt: '2026-11-29T10:00:00Z',
            updatedAt: '2026-11-29T10:08:00Z',
          },
          auditEvents: [
            {
              id: 'merged',
              runId: 'run-cd-3',
              eventType: 'run.succeeded',
              payload: {},
              actorUserId: null,
              createdAt: '2026-11-29T10:05:00Z',
            },
            {
              id: 'deploy',
              runId: 'run-cd-3',
              eventType: 'run.deploy_failed',
              payload: { error: 'production is still red' },
              actorUserId: null,
              createdAt: '2026-11-29T10:07:00Z',
            },
          ],
          sandboxResults: [],
          prPublication: null,
          latestPatch: null,
        })),
      },
    })

    expect((await screen.findAllByText('Deploy still failing')).length).toBeGreaterThan(0)
    expect(screen.getByText('production is still red')).toBeInTheDocument()
  })

  it('shows the deploy journey when the directory says cd and the open detail is still ci', async () => {
    useHealDirectoryStore.setState({
      heals: {
        'run-stale-cd': {
          runId: 'run-stale-cd',
          repositoryId: 'repo-1',
          sourceSha: 'abc1234567890',
          status: 'running',
          kind: 'cd',
          createdAt: '2026-11-29T10:00:00Z',
          updatedAt: '2026-11-29T10:01:00Z',
          title: 'demo-app · abc1234',
        },
      },
      repositories: {
        'repo-1': {
          id: 'repo-1',
          owner: 'madhav',
          name: 'demo-app',
          defaultBranch: 'main',
          color: '#888',
        },
      },
    })
    useHealViewStore.setState({ panel: 'timeline' })
    const user = userEvent.setup()

    renderWithProviders(<HealSurface runId="run-stale-cd" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        getRun: vi.fn(async () => ({
          run: {
            id: 'run-stale-cd',
            repositoryId: 'repo-1',
            sourceSha: 'abc1234567890',
            targetBranch: 'main',
            status: 'running' as const,
            kind: 'ci' as const,
            version: 1,
            createdAt: '2026-11-29T10:00:00Z',
            updatedAt: '2026-11-29T10:01:00Z',
          },
          auditEvents: [
            {
              id: 'ev-retrieved',
              runId: 'run-stale-cd',
              eventType: 'run.retrieved',
              payload: {
                environment: 'production',
                workflowPath: '.github/workflows/deploy.yml',
                workflowName: 'Deploy',
              },
              actorUserId: null,
              createdAt: '2026-11-29T10:00:05Z',
            },
          ],
          sandboxResults: [],
          prPublication: null,
          latestPatch: null,
        })),
      },
    })

    const pipeline = await screen.findByTestId('heal-pipeline')
    expect(screen.getByTestId('heal-rail-deploy')).toBeInTheDocument()
    expect(pipeline).toHaveTextContent('Deploy failed')
    expect(pipeline).toHaveTextContent('Next deploy')
    expect(pipeline).not.toHaveTextContent('Retrieve')

    await user.click(screen.getByTestId('heal-rail-deploy'))
    const panel = await screen.findByTestId('heal-deploy-panel')
    expect(panel).toHaveTextContent('production')
    expect(panel).toHaveTextContent('Deploy failed')
    expect(panel).toHaveTextContent('Next deploy')
  })

  it('does not show the deploy panel or deploy steps for a ci heal', async () => {
    useHealDirectoryStore.setState({
      heals: {
        'run-ci': {
          runId: 'run-ci',
          repositoryId: 'repo-1',
          sourceSha: 'abc1234567890',
          status: 'running',
          kind: 'ci',
          createdAt: '2026-11-29T10:00:00Z',
          updatedAt: '2026-11-29T10:01:00Z',
          title: 'demo-app · abc1234',
        },
      },
      repositories: {},
    })
    useHealViewStore.setState({ panel: 'deploy' })

    renderWithProviders(<HealSurface runId="run-ci" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        getRun: vi.fn(async () => ({
          run: {
            id: 'run-ci',
            repositoryId: 'repo-1',
            sourceSha: 'abc1234567890',
            targetBranch: 'main',
            status: 'running' as const,
            kind: 'ci' as const,
            version: 1,
            createdAt: '2026-11-29T10:00:00Z',
            updatedAt: '2026-11-29T10:01:00Z',
          },
          auditEvents: [
            {
              id: 'ev-1',
              runId: 'run-ci',
              eventType: 'run.retrieved',
              payload: {},
              actorUserId: null,
              createdAt: '2026-11-29T10:00:10Z',
            },
          ],
          sandboxResults: [],
          prPublication: null,
          latestPatch: null,
        })),
      },
    })

    const pipeline = await screen.findByTestId('heal-pipeline')
    expect(screen.queryByTestId('heal-rail-deploy')).not.toBeInTheDocument()
    expect(screen.queryByTestId('heal-deploy-panel')).not.toBeInTheDocument()
    expect(pipeline).toHaveTextContent('Retrieve')
    expect(pipeline).not.toHaveTextContent('Next deploy')
  })
})
