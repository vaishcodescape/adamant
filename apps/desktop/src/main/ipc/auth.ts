import { IpcChannel } from '@adamant/desktop-contract'
import { PublicError } from '../../../../../packages/contract/src/errors.ts'
import * as api from '../api-client'
import { forgetLocalLlmData } from '../provider-profiles'
import { handle } from './handle'

export function registerAuthIpc(): void {
  handle(IpcChannel.AuthStatus, () => api.getAuthStatus())
  handle(IpcChannel.AuthStartGithub, () => api.startGithubSignIn())
  handle(IpcChannel.AuthCancel, () => api.cancelSignIn())
  handle(IpcChannel.AuthSignOut, () => api.signOut())
  handle(IpcChannel.AuthDeleteAccount, async (_event, githubLogin: unknown) => {
    const status = await api.deleteAccount(githubLogin)
    try {
      await forgetLocalLlmData()
    } catch (error) {
      console.error('[ipc] local provider data could not be cleared', error)
      throw new PublicError(
        'unavailable',
        'The account was deleted. Provider data on this computer could not be cleared.',
      )
    }
    return status
  })
  handle(IpcChannel.AuthAvatar, () => api.getAvatar())
}
