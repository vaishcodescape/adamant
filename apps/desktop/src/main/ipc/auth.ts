import { handle } from './handle'
import { IpcChannel } from '@adamant/desktop-contract'
import * as api from '../api-client'

export function registerAuthIpc(): void {
  handle(IpcChannel.AuthStatus, () => api.getAuthStatus())
  handle(IpcChannel.AuthStartGithub, () => api.startGithubSignIn())
  handle(IpcChannel.AuthCancel, () => api.cancelSignIn())
  handle(IpcChannel.AuthSignOut, () => api.signOut())
  handle(IpcChannel.AuthAvatar, () => api.getAvatar())
}
