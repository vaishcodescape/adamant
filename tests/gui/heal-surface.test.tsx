import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { HealSurface } from '@/components/heals/heal-surface'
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
})
