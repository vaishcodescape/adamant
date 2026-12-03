import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type CommitDetail,
  type ConflictResolution,
  type ConflictSettingsStatus,
  type RepositoryVulnerabilities,
  type GithubAccountRepoList,
  type GithubInstall,
  type GithubInstallationStatus,
  type PullRequestDetail,
  type RepositoryActivity,
  type RepositoryFolder,
} from '@adamant/desktop-contract'

export const githubApi: Pick<
  AdamantApi,
  | 'getRepositoryHealSettings'
  | 'setRepositoryHealSettings'
  | 'listRepositoryHealSettings'
  | 'stopAllRepositoryHealing'
  | 'getRepositoryActivity'
  | 'getRepositoryCommit'
  | 'getPullRequest'
  | 'mergePullRequest'
  | 'openRepositoryFolder'
  | 'getGithubInstall'
  | 'openGithubInstall'
  | 'getGithubInstallationStatus'
  | 'listGithubAccountRepos'
  | 'connectGithubAccountRepo'
  | 'getRepositoryVulnerabilities'
  | 'fixRepositoryVulnerability'
  | 'scanRepositoryVulnerabilities'
  | 'getRepositoryConflicts'
  | 'resolveRepositoryConflict'
  | 'getRepositoryConflictSettings'
  | 'setRepositoryConflictSettings'
> = {
  getRepositoryHealSettings: (id) => ipcRenderer.invoke(IpcChannel.RepositoryHealSettingsGet, id),
  setRepositoryHealSettings: (id, settings) =>
    ipcRenderer.invoke(IpcChannel.RepositoryHealSettingsSet, id, settings),
  listRepositoryHealSettings: () => ipcRenderer.invoke(IpcChannel.RepositoryHealSettingsList),
  stopAllRepositoryHealing: () =>
    ipcRenderer.invoke(IpcChannel.RepositoryHealStopAll) as Promise<number>,
  getRepositoryActivity: (repositoryId) =>
    ipcRenderer.invoke(IpcChannel.RepositoryActivity, repositoryId) as Promise<RepositoryActivity>,
  getRepositoryCommit: (repositoryId, sha) =>
    ipcRenderer.invoke(IpcChannel.RepositoryCommitGet, repositoryId, sha) as Promise<CommitDetail>,
  getPullRequest: (repositoryId, number) =>
    ipcRenderer.invoke(
      IpcChannel.RepositoryPullRequestGet,
      repositoryId,
      number,
    ) as Promise<PullRequestDetail>,
  mergePullRequest: (repositoryId, number, method, headSha) =>
    ipcRenderer.invoke(
      IpcChannel.RepositoryPullRequestMerge,
      repositoryId,
      number,
      method,
      headSha,
    ) as Promise<void>,
  openRepositoryFolder: (repositoryId) =>
    ipcRenderer.invoke(
      IpcChannel.RepositoryFolderOpen,
      repositoryId,
    ) as Promise<RepositoryFolder | null>,
  getGithubInstall: () => ipcRenderer.invoke(IpcChannel.GithubInstallGet) as Promise<GithubInstall>,
  openGithubInstall: () => ipcRenderer.invoke(IpcChannel.GithubInstallOpen) as Promise<void>,
  getGithubInstallationStatus: (owner, name) =>
    ipcRenderer.invoke(
      IpcChannel.GithubInstallationStatus,
      owner,
      name,
    ) as Promise<GithubInstallationStatus | null>,
  listGithubAccountRepos: () =>
    ipcRenderer.invoke(IpcChannel.GithubAccountRepos) as Promise<GithubAccountRepoList>,
  connectGithubAccountRepo: (githubRepoId) =>
    ipcRenderer.invoke(IpcChannel.GithubAccountRepoConnect, githubRepoId) as Promise<void>,
  getRepositoryVulnerabilities: (repositoryId) =>
    ipcRenderer.invoke(
      IpcChannel.RepositoryVulnerabilitiesGet,
      repositoryId,
    ) as Promise<RepositoryVulnerabilities>,
  scanRepositoryVulnerabilities: (repositoryId) =>
    ipcRenderer.invoke(IpcChannel.RepositoryVulnerabilityScan, repositoryId) as Promise<void>,
  fixRepositoryVulnerability: (repositoryId, findingId) =>
    ipcRenderer.invoke(IpcChannel.RepositoryVulnerabilityFix, repositoryId, findingId) as Promise<{
      runId: string
      status: string
    }>,
  getRepositoryConflicts: (repositoryId) =>
    ipcRenderer.invoke(IpcChannel.RepositoryConflictsGet, repositoryId) as Promise<
      ConflictResolution[]
    >,
  resolveRepositoryConflict: (repositoryId, request) =>
    ipcRenderer.invoke(
      IpcChannel.RepositoryConflictResolve,
      repositoryId,
      request,
    ) as Promise<ConflictResolution>,
  getRepositoryConflictSettings: (repositoryId) =>
    ipcRenderer.invoke(
      IpcChannel.RepositoryConflictSettingsGet,
      repositoryId,
    ) as Promise<ConflictSettingsStatus>,
  setRepositoryConflictSettings: (repositoryId, settings) =>
    ipcRenderer.invoke(
      IpcChannel.RepositoryConflictSettingsSet,
      repositoryId,
      settings,
    ) as Promise<ConflictSettingsStatus>,
}
