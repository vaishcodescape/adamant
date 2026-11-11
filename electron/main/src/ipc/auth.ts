import { ipcMain } from 'electron'
import { IpcChannel } from '@adamant/shared'
import * as api from '../api-client'

export function registerAuthIpc(): void {
  ipcMain.handle(IpcChannel.AuthStatus, () => api.getAuthStatus())
  ipcMain.handle(IpcChannel.AuthStartGithub, () => api.startGithubSignIn())
  ipcMain.handle(IpcChannel.AuthCancel, () => api.cancelSignIn())
  ipcMain.handle(IpcChannel.AuthSignOut, () => api.signOut())
  ipcMain.handle(IpcChannel.AuthAvatar, () => api.getAvatar())
}
