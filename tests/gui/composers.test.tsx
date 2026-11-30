import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { HomeComposer } from '@/components/home/composer/home-composer'
import { useAgentRunStore } from '@/stores/composer/agent-run-store'
import { useComposerDraftStore, useComposerStore } from '@/stores/composer/composer-store'
import { HOME_CHAT_KEY } from '@/stores/composer/message-queue-store'
import { renderWithProviders } from './test-utils'

describe('GUI: HomeComposer mode switching and prompt interactions', () => {
  it('renders Agent and Self-heal mode switcher and toggles cleanly', async () => {
    useComposerStore.setState({ mode: 'agent' })
    const user = userEvent.setup()

    renderWithProviders(<HomeComposer workspaceSlot={null} active={true} />, {
      bridge: {
        getAuthStatus: vi.fn(async () => ({
          state: 'signed-in' as const,
          apiUrl: 'http://localhost:8787',
          user: {
            id: 'u1',
            username: 'github_madhav',
            name: 'Madhav',
            email: null,
            providers: ['github'],
          },
        })),
      },
    })

    const switchToHealing = await screen.findByRole('button', { name: /switch to healing mode/i })
    await user.click(switchToHealing)

    await waitFor(() => {
      expect(useComposerStore.getState().mode).toBe('repair')
    })

    const switchToAgent = await screen.findByRole('button', { name: /switch to agent mode/i })
    await user.click(switchToAgent)

    await waitFor(() => {
      expect(useComposerStore.getState().mode).toBe('agent')
    })
  })

  it('keeps send disabled cleanly when no workspace folder is selected', async () => {
    useComposerStore.setState({ mode: 'agent' })
    renderWithProviders(<HomeComposer workspaceSlot={null} active={true} />)

    const send = await screen.findByRole('button', { name: 'Send' })
    expect(send).toHaveAttribute('aria-disabled', 'true')
  })

  it('stops a running turn when the draft is empty, and sends once something is written', async () => {
    useComposerStore.setState({ mode: 'agent' })
    useComposerDraftStore.setState({ drafts: { repair: '', agent: '' } })
    useAgentRunStore.setState({
      turns: {
        [HOME_CHAT_KEY]: {
          state: 'running',
          runId: 'run-1',
          messageId: 'msg-1',
          summary: null,
          patch: null,
          error: null,
          steps: [],
          plan: null,
        },
      },
    })
    const user = userEvent.setup()
    renderWithProviders(<HomeComposer workspaceSlot={null} active={true} />)

    const stop = await screen.findByTestId('composer-stop')
    await user.click(stop)
    expect(screen.queryByTestId('composer-send')).not.toBeInTheDocument()

    useComposerDraftStore.getState().setDraft('agent', 'queue this next')
    const send = await screen.findByTestId('composer-send')
    expect(screen.queryByTestId('composer-stop')).not.toBeInTheDocument()
    await user.click(send)
    expect(
      (await screen.findAllByText('Add a folder before asking the agent.')).length,
    ).toBeGreaterThan(0)

    useAgentRunStore.setState({ turns: {} })
    useComposerDraftStore.setState({ drafts: { repair: '', agent: '' } })
  })
})
