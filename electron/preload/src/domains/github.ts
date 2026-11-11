import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type GithubInstall,
  type GithubInstallationStatus,
} from '@adamant/shared'

export const githubApi: Pick<
  AdamantApi,
  'getGithubInstall' | 'openGithubInstall' | 'getGithubInstallationStatus'
> = {
  getGithubInstall: () => ipcRenderer.invoke(IpcChannel.GithubInstallGet) as Promise<GithubInstall>,
  openGithubInstall: () => ipcRenderer.invoke(IpcChannel.GithubInstallOpen) as Promise<void>,
  getGithubInstallationStatus: (owner, name) =>
    ipcRenderer.invoke(
      IpcChannel.GithubInstallationStatus,
      owner,
      name,
    ) as Promise<GithubInstallationStatus | null>,
}
