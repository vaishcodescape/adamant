import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { type RepositoryActivity, type RunSummary } from '@adamant/desktop-contract'
import { RepositorySurface } from '@/components/repositories/repository-surface'
import { renderWithProviders } from './test-utils'

const signedIn = {
  state: 'signed-in' as const,
  apiUrl: 'http://localhost:8787',
  user: { id: 'u1', username: 'madhav', name: 'Madhav', email: null, providers: ['github'] },
}

const repository = { id: 'repo-1', owner: 'madhav', name: 'demo-app', defaultBranch: 'main' }
const FAILING_SHA = 'f'.repeat(40)
const GREEN_SHA = 'a'.repeat(40)

function run(id: string, status: RunSummary['status'], sourceSha: string): RunSummary {
  return {
    id,
    repositoryId: 'repo-1',
    sourceSha,
    targetBranch: 'main',
    status,
    kind: 'ci',
    version: 1,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:01:00Z',
  }
}

const activity: RepositoryActivity = {
  checks: [
    {
      id: 'check-1',
      name: 'CI / test',
      workflow: '.github/workflows/ci.yml',
      sha: FAILING_SHA,
      branch: 'main',
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/madhav/demo-app/actions/runs/1',
      updatedAt: '2026-12-02T09:59:00Z',
    },
    {
      id: 'check-2',
      name: 'Deploy',
      workflow: '.github/workflows/deploy.yml',
      sha: GREEN_SHA,
      branch: 'main',
      status: 'completed',
      conclusion: 'success',
      url: 'https://github.com/madhav/demo-app/actions/runs/2',
      updatedAt: '2026-12-02T09:00:00Z',
    },
  ],
  commits: [
    {
      sha: FAILING_SHA,
      message: 'Break the discount formula\n\nA longer body that is not shown.',
      author: 'madhav',
      date: '2026-12-02T09:58:00Z',
      url: `https://github.com/madhav/demo-app/commit/${FAILING_SHA}`,
    },
  ],
  pullRequests: [
    {
      number: 7,
      title: 'Add checkout page',
      headBranch: 'feature/checkout',
      baseBranch: 'main',
      headSha: 'c'.repeat(40),
      mergeable: 'CONFLICTING',
      url: 'https://github.com/madhav/demo-app/pull/7',
      updatedAt: '2026-12-02T09:30:00Z',
      draft: false,
    },
  ],
  errors: [],
  checkedAt: '2026-12-02T10:00:00Z',
}

function renderRepository(overrides: Record<string, unknown> = {}) {
  const getRepositoryActivity = vi.fn(async () => activity)
  const result = renderWithProviders(<RepositorySurface repoId="repo-1" />, {
    bridge: {
      getAuthStatus: vi.fn(async () => signedIn),
      listRepositories: vi.fn(async () => [repository]),
      listRuns: vi.fn(async () => [
        run('heal-review', 'awaiting_hitl', FAILING_SHA),
        run('heal-running', 'running', 'b'.repeat(40)),
        run('heal-failed', 'failed', 'd'.repeat(40)),
      ]),
      getRepositoryActivity,
      ...overrides,
    },
  })
  return { ...result, getRepositoryActivity }
}

describe('GUI: RepositorySurface (repository workspace)', () => {
  it('shows the repository name and asks GitHub for its activity once signed in', async () => {
    const { getRepositoryActivity } = renderRepository()
    expect((await screen.findAllByText(/madhav\/demo-app/)).length).toBeGreaterThan(0)
    await waitFor(() => expect(getRepositoryActivity).toHaveBeenCalledWith('repo-1'))
  })

  it('lists the failing check, the latest commit and the conflicting pull request', async () => {
    renderRepository()
    expect((await screen.findAllByText(/CI \/ test/)).length).toBeGreaterThan(0)
    expect((await screen.findAllByText(/Break the discount formula/)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/A longer body that is not shown/)).not.toBeInTheDocument()
    expect((await screen.findAllByText(/Add checkout page/)).length).toBeGreaterThan(0)
  })

  it('shows the heals of this repository', async () => {
    renderRepository()
    await screen.findAllByText(/madhav\/demo-app/)
    const body = document.body
    await waitFor(() =>
      expect(within(body).getAllByText(/review|running|failed/i).length).toBeGreaterThan(0),
    )
  })

  it('opens a check beside the overview when its row is chosen', async () => {
    const user = userEvent.setup()
    renderRepository()
    const [row] = await screen.findAllByText(/CI \/ test/)
    if (row === undefined) throw new Error('no check row')
    await user.click(row)
    await waitFor(() => expect(screen.getAllByText(/CI \/ test/).length).toBeGreaterThan(1))
  })

  it('says what went wrong when GitHub activity cannot be read', async () => {
    renderRepository({
      getRepositoryActivity: vi.fn(async () => {
        throw new Error('GitHub did not answer.')
      }),
    })
    expect(
      (await screen.findAllByText(/GitHub did not answer|could not|couldn’t/i)).length,
    ).toBeGreaterThan(0)
  })

  it('asks to sign in before reading anything when signed out', async () => {
    const getRepositoryActivity = vi.fn(async () => activity)
    renderWithProviders(<RepositorySurface repoId="repo-1" />, {
      bridge: { listRepositories: vi.fn(async () => [repository]), getRepositoryActivity },
    })
    await screen.findAllByText(/Repository|demo-app/)
    expect(getRepositoryActivity).not.toHaveBeenCalled()
  })
})
