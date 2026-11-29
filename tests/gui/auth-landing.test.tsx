import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AuthLandingPage } from '@/components/auth/auth-landing-page'
import { renderWithProviders } from './test-utils'

describe('GUI: AuthLandingPage and SignInControls', () => {
  it('renders GitHub sign-in control inside Electron and starts OAuth when clicked', async () => {
    const startGithubSignIn = vi.fn(async () => ({
      state: 'pending' as const,
      apiUrl: 'http://localhost:8787',
      userCode: 'WXYZ-9876',
      verificationUrl: 'https://github.com/login/device',
    }))
    const user = userEvent.setup()

    renderWithProviders(<AuthLandingPage />, {
      bridge: {
        getAuthStatus: vi.fn(async () => ({
          state: 'signed-out' as const,
          apiUrl: 'http://localhost:8787',
        })),
        startGithubSignIn,
      },
    })

    const button = await screen.findByRole('button', { name: /sign in with github/i })
    expect(button).toBeInTheDocument()

    await user.click(button)
    await waitFor(() => {
      expect(startGithubSignIn).toHaveBeenCalledTimes(1)
    })
  })

  it('displays device userCode in pending state and cancels GitHub sign-in cleanly', async () => {
    const cancelSignIn = vi.fn(async () => ({
      state: 'signed-out' as const,
      apiUrl: 'http://localhost:8787',
    }))
    const user = userEvent.setup()

    renderWithProviders(<AuthLandingPage />, {
      bridge: {
        getAuthStatus: vi.fn(async () => ({
          state: 'pending' as const,
          apiUrl: 'http://localhost:8787',
          userCode: 'ABCD-1234',
          verificationUrl: 'https://github.com/login/device',
        })),
        cancelSignIn,
      },
    })

    expect(await screen.findByText(/paste this code in your browser/i)).toBeInTheDocument()
    const cancelButton = await screen.findByTestId('signin-cancel')
    await user.click(cancelButton)
    await waitFor(() => {
      expect(cancelSignIn).toHaveBeenCalledTimes(1)
    })
  })
})
