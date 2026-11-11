import { ipcMain } from 'electron'
import { IpcChannel } from '@adamant/shared'
import * as api from '../api-client'
import { listGithubAccountRepos, openGithubAccountRepoInstall } from '../github-account-list.mjs'
import { githubRepositoryRef } from '../validate.mjs'

const GITHUB_REPO_ID = /^\d{1,20}$/

export function registerGithubIpc(): void {
  ipcMain.handle(IpcChannel.GithubInstallGet, () => api.getGithubInstall())
  // Takes nothing from the renderer: which page opens is the API's answer, checked in main.
  ipcMain.handle(IpcChannel.GithubInstallOpen, () => api.openGithubInstall())
  // The renderer is untrusted: only a single owner and a single repository name get through.
  ipcMain.handle(IpcChannel.GithubInstallationStatus, (_event, owner: unknown, name: unknown) => {
    const repository = githubRepositoryRef(owner, name)
    return api.getGithubInstallationStatus(repository.owner, repository.name)
  })
  ipcMain.handle(IpcChannel.GithubAccountRepos, () => listGithubAccountRepos())
  ipcMain.handle(IpcChannel.GithubAccountRepoConnect, (_event, githubRepoId: unknown) => {
    if (typeof githubRepoId !== 'string' || !GITHUB_REPO_ID.test(githubRepoId)) {
      throw new Error('Choose a repository from the list.')
    }
    return openGithubAccountRepoInstall(githubRepoId)
  })
}
