import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type HealModelChoice } from '@adamant/desktop-contract'
import { HealModelPicker } from '@/components/home/pickers/heal-model-picker'
import { withPrimaryChoice } from '@/hooks/api/use-repository-policy'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'
import { renderWithProviders } from './test-utils'

const signedIn = {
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

const claudeModels = [
  {
    id: 'default',
    label: 'Default',
    description: 'The model Claude Code is configured with',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const,
  },
  {
    id: 'opus',
    label: 'Opus',
    description: 'The newest Opus',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const,
  },
  {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    description: 'claude-opus-5-5',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const,
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    description: 'claude-sonnet-5-5',
    efforts: ['low', 'medium', 'high', 'xhigh'] as const,
  },
  {
    id: 'bad model',
    label: 'Spaces',
    description: 'rejected',
    efforts: [] as const,
  },
  {
    id: 'claude@bad',
    label: 'At',
    description: 'rejected',
    efforts: [] as const,
  },
]

describe('HealModelPicker local CLI models', () => {
  it('saves a specific Claude model from the local CLI when the worker catalog lists a different model and marks Claude unavailable', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    renderWithProviders(
      <HealModelPicker
        disabled={false}
        value={{ provider: 'claude', model: 'gpt-6.2-sol', effort: 'high' }}
        onChange={onChange}
      />,
      {
        bridge: {
          getAuthStatus: vi.fn(async () => signedIn),
          listHealModels: vi.fn(async () => [
            {
              provider: 'claude' as const,
              available: false,
              reason: 'Install Claude Code and sign in',
              reasonCode: 'not_installed' as const,
              models: [{ id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: ['high' as const] }],
            },
          ]),
          detectProviders: vi.fn(async () => [
            { id: 'claude' as const, installed: true, path: '/usr/local/bin/claude' },
            { id: 'codex' as const, installed: false, path: null },
            { id: 'cursor' as const, installed: false, path: null },
            { id: 'openrouter' as const, installed: false, path: null },
          ]),
          listProviderModels: vi.fn(async (providerId) => ({
            providerId,
            profileId: null,
            error: null,
            models:
              providerId === 'claude'
                ? claudeModels.map((model) => ({ ...model, efforts: [...model.efforts] }))
                : [],
          })),
        },
      },
    )

    const trigger = await screen.findByTestId('heal-model')
    expect(trigger).toHaveTextContent('Claude default')
    expect(trigger).not.toHaveTextContent('gpt')
    await user.click(trigger)
    expect(await screen.findByRole('option', { name: /Haiku 5.5/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /^Opus$/ })).not.toBeInTheDocument()
    const option = await screen.findByRole('option', { name: /Opus 5.5/ })
    expect(option).not.toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('option', { name: /Spaces/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /^At/ })).not.toBeInTheDocument()
    await user.click(option)

    expect(onChange).toHaveBeenCalledTimes(1)
    const choice = onChange.mock.calls[0]?.[0] as HealModelChoice
    expect(choice).toEqual({
      provider: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
    })
    expect(withPrimaryChoice({ provider: 'claude', effort: 'high' }, choice)).toEqual({
      provider: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
    })
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /Opus 5.5/ })).not.toBeInTheDocument()
    })
  })

  it('leaves a provider that is switched off out of the healing model list', async () => {
    useProviderSettingsStore.setState({ disabledProviderIds: ['codex', 'cursor'] })
    const user = userEvent.setup()
    renderWithProviders(
      <HealModelPicker
        disabled={false}
        value={{ provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' }}
        onChange={vi.fn()}
      />,
      {
        bridge: {
          getAuthStatus: vi.fn(async () => signedIn),
          listHealModels: vi.fn(async () => []),
          detectProviders: vi.fn(async () => [
            { id: 'claude' as const, installed: true, path: '/usr/local/bin/claude' },
            { id: 'codex' as const, installed: true, path: '/usr/local/bin/codex' },
            { id: 'cursor' as const, installed: true, path: '/usr/local/bin/cursor-agent' },
            { id: 'openrouter' as const, installed: false, path: null },
          ]),
          listProviderModels: vi.fn(async (providerId) => ({
            providerId,
            profileId: null,
            error: null,
            models: [],
          })),
        },
      },
    )

    const trigger = await screen.findByTestId('heal-model')
    expect(trigger).toHaveTextContent('Claude default')
    expect(trigger).not.toHaveTextContent('gpt')
    await user.click(trigger)
    expect(screen.queryByRole('tab', { name: 'Codex' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Cursor' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Claude' })).toBeInTheDocument()
  })
})

afterEach(() => {
  useProviderSettingsStore.setState({ disabledProviderIds: [] })
})
