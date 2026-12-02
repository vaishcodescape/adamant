import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type GithubAccountRepo } from '@adamant/desktop-contract'
import { ConnectRepositoryDialog } from '@/components/github/connect-repository-dialog'
import { useConnectReposStore } from '@/stores/github/connect-repos-store'
import { renderWithProviders } from './test-utils'

const signedIn = {
  state: 'signed-in' as const,
  apiUrl: 'http://localhost:8787',
  user: { id: 'u1', username: 'madhav', name: 'Madhav', email: null, providers: ['github'] },
}

const repo = (name: string, repositoryId: string | null, isPrivate = false): GithubAccountRepo => ({
  id: `gh-${name}`,
  owner: 'madhav',
  name,
  private: isPrivate,
  admin: true,
  repositoryId,
})

const repos = [
  repo('adamant-test-repo', 'repo-1', true),
  repo('portfolio', null),
  repo('notes-app', null),
]

function openDialog(bridge: Record<string, unknown> = {}) {
  const connectGithubAccountRepo = vi.fn(async () => {})
  const rendered = renderWithProviders(<ConnectRepositoryDialog />, {
    bridge: {
      getAuthStatus: vi.fn(async () => signedIn),
      listGithubAccountRepos: vi.fn(async () => ({
        source: 'gh' as const,
        repos,
        connectedError: null,
      })),
      connectGithubAccountRepo,
      ...bridge,
    },
  })
  act(() => useConnectReposStore.getState().setOpen(true))
  return { ...rendered, connectGithubAccountRepo }
}

afterEach(() => act(() => useConnectReposStore.getState().setOpen(false)))

describe('GUI: ConnectRepositoryDialog', () => {
  it('lists connected and not-yet-connected repositories with a private marker', async () => {
    openDialog()
    expect(await screen.findByText('Which repository?')).toBeInTheDocument()
    expect(
      await screen.findByTestId('connect-repository-madhav-adamant-test-repo'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('connect-repository-madhav-portfolio')).toBeInTheDocument()
    expect(screen.getByText('Private')).toBeInTheDocument()
  })

  it('narrows the list as the person types', async () => {
    const user = userEvent.setup()
    openDialog()
    await screen.findByTestId('connect-repository-madhav-portfolio')
    await user.type(screen.getByTestId('connect-repository-search'), 'notes')
    await waitFor(() =>
      expect(screen.queryByTestId('connect-repository-madhav-portfolio')).not.toBeInTheDocument(),
    )
    expect(screen.getByTestId('connect-repository-madhav-notes-app')).toBeInTheDocument()
  })

  it('opens an already-connected repository and closes the dialog', async () => {
    const user = userEvent.setup()
    const { connectGithubAccountRepo } = openDialog()
    await user.click(await screen.findByTestId('connect-repository-madhav-adamant-test-repo'))
    await waitFor(() => expect(useConnectReposStore.getState().open).toBe(false))
    expect(connectGithubAccountRepo).not.toHaveBeenCalled()
  })

  it('opens GitHub to install the App for a new repository and waits for it', async () => {
    const user = userEvent.setup()
    const getGithubInstallationStatus = vi.fn(async () => null)
    const { connectGithubAccountRepo } = openDialog({ getGithubInstallationStatus })
    await user.click(await screen.findByTestId('connect-repository-madhav-portfolio'))
    await waitFor(() => expect(connectGithubAccountRepo).toHaveBeenCalledWith('gh-portfolio'))
    await waitFor(() =>
      expect(getGithubInstallationStatus).toHaveBeenCalledWith('madhav', 'portfolio'),
    )
    expect(useConnectReposStore.getState().open).toBe(true)
  })

  it('chooses with the keyboard: arrows move, Enter connects', async () => {
    const user = userEvent.setup()
    const { connectGithubAccountRepo } = openDialog({
      getGithubInstallationStatus: vi.fn(async () => null),
    })
    const search = await screen.findByTestId('connect-repository-search')
    await screen.findByTestId('connect-repository-madhav-portfolio')
    await user.click(search)
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(connectGithubAccountRepo).toHaveBeenCalledTimes(1))
  })

  it('says why GitHub could not be opened and stays on the list', async () => {
    const user = userEvent.setup()
    openDialog({
      connectGithubAccountRepo: vi.fn(async () => {
        throw new Error('The browser could not be opened.')
      }),
    })
    await user.click(await screen.findByTestId('connect-repository-madhav-notes-app'))
    expect(await screen.findByRole('status')).toHaveTextContent(/could not|Could not/)
    expect(screen.getByTestId('connect-repository-search')).toBeInTheDocument()
  })

  it('explains a public-only list and a failed list', async () => {
    openDialog({
      listGithubAccountRepos: vi.fn(async () => ({
        source: 'public' as const,
        repos,
        connectedError: 'Connected repositories could not be read.',
      })),
    })
    expect(await screen.findByText(/Public repositories only/)).toBeInTheDocument()
    expect(screen.getByText('Connected repositories could not be read.')).toBeInTheDocument()
  })

  it('asks to sign in when signed out', async () => {
    renderWithProviders(<ConnectRepositoryDialog />)
    act(() => useConnectReposStore.getState().setOpen(true))
    expect(await screen.findByText('Sign in to connect a repository.')).toBeInTheDocument()
  })
})
