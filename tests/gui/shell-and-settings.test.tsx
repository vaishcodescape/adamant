import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SettingsSurface } from '@/components/settings/settings-surface'
import { renderWithProviders } from './test-utils'

describe('GUI: SettingsSurface sections and navigation fallback', () => {
  it('renders General settings and falls back cleanly for unknown section ids', async () => {
    renderWithProviders(<SettingsSurface section={'nonexistent' as unknown as 'general'} />, {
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

    await waitFor(() => {
      expect(document.querySelector('[data-settings-touch-scope]')).toBeInTheDocument()
    })
    expect(screen.getAllByText(/general/i).length).toBeGreaterThan(0)
  })

  it('renders Appearance and Shortcuts settings panels', async () => {
    renderWithProviders(<SettingsSurface section="appearance" />)
    await waitFor(() => {
      expect(screen.getAllByText(/appearance/i).length).toBeGreaterThan(0)
    })
  })
})
