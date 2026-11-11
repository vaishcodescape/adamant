import { ipcMain } from 'electron'
import { IpcChannel } from '@adamant/shared'
import * as api from '../api-client'
import { githubRepositoryRef } from '../validate.mjs'

export function registerGithubIpc(): void {
  ipcMain.handle(IpcChannel.GithubInstallGet, () => api.getGithubInstall())
  // Takes nothing from the renderer: which page opens is the API's answer, checked in main.
  ipcMain.handle(IpcChannel.GithubInstallOpen, () => api.openGithubInstall())
  // The renderer is untrusted: only a single owner and a single repository name get through.
  ipcMain.handle(IpcChannel.GithubInstallationStatus, (_event, owner: unknown, name: unknown) => {
    const repository = githubRepositoryRef(owner, name)
    return api.getGithubInstallationStatus(repository.owner, repository.name)
  })
}
