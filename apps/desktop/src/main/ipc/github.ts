import { RepositoryHealSettingsSchema } from '../../../../../packages/contract/src/heal-settings.ts'
import {
  ConflictSettingsSchema,
  ResolveConflictRequestSchema,
} from '../../../../../packages/contract/src/conflicts.ts'
import { z } from 'zod'
import { loadRepositoryActivity } from '../repository-activity.mjs'
import { BrowserWindow } from 'electron'
import { handle } from './handle'
import { IpcChannel, isMergeMethod } from '@adamant/desktop-contract'
import * as api from '../api-client'
import { listGithubAccountRepos, openGithubAccountRepoInstall } from '../github-account-list.mjs'
import { loadCommitDetail, loadPullRequestDetail, mergePullRequest } from '../github-detail.mjs'
import { githubRepositoryRef } from '../validate.mjs'
import { openRepositoryFolder } from '../workspaces'

const GITHUB_REPO_ID = /^\d{1,20}$/

/** The connected repository with this id, by the API's list; the renderer's id picks, never names. */
async function connectedRepository(id: unknown): Promise<{ owner: string; name: string }> {
  if (typeof id !== 'string' || id.length === 0 || id.length > 200)
    throw new Error('Choose a connected repository')
  const repository = (await api.listRepositories()).find((repo) => repo.id === id)
  if (!repository) throw new Error('Repository is not connected')
  return githubRepositoryRef(repository.owner, repository.name)
}

/** The API's id of a connected repository, as the renderer sent it; the API checks access. */
function repositoryIdOf(id: unknown): string {
  if (typeof id !== 'string' || id.length === 0 || id.length > 200)
    throw new Error('Choose a connected repository')
  return id
}

function pullNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1e9)
    throw new Error('Choose a pull request')
  return value
}

export function registerGithubIpc(): void {
  handle(IpcChannel.RepositoryHealSettingsGet, (_event, id: unknown) =>
    api.getRepositoryHealSettings(z.uuid().parse(id)),
  )
  handle(IpcChannel.RepositoryHealSettingsSet, (_event, id: unknown, settings: unknown) =>
    api.setRepositoryHealSettings(z.uuid().parse(id), RepositoryHealSettingsSchema.parse(settings)),
  )
  // Neither takes anything from the renderer; who may change what is decided by the API.
  handle(IpcChannel.RepositoryHealSettingsList, () => api.listRepositoryHealSettings())
  handle(IpcChannel.RepositoryHealStopAll, () => api.stopAllRepositoryHealing())
  handle(IpcChannel.RepositoryActivity, async (_event, id: unknown) => {
    const ref = await connectedRepository(id)
    return loadRepositoryActivity(ref.owner, ref.name)
  })
  handle(IpcChannel.RepositoryCommitGet, async (_event, id: unknown, sha: unknown) => {
    const ref = await connectedRepository(id)
    if (typeof sha !== 'string') throw new Error('That is not a commit SHA.')
    return loadCommitDetail(ref.owner, ref.name, sha)
  })
  handle(IpcChannel.RepositoryPullRequestGet, async (_event, id: unknown, number: unknown) => {
    const ref = await connectedRepository(id)
    return loadPullRequestDetail(ref.owner, ref.name, pullNumber(number))
  })
  handle(
    IpcChannel.RepositoryPullRequestMerge,
    async (_event, id: unknown, number: unknown, method: unknown, headSha: unknown) => {
      const ref = await connectedRepository(id)
      if (!isMergeMethod(method)) throw new Error('Choose a merge method')
      if (typeof headSha !== 'string') throw new Error('Reload the pull request and try again.')
      await mergePullRequest(ref.owner, ref.name, pullNumber(number), method, headSha)
    },
  )
  handle(IpcChannel.RepositoryFolderOpen, async (event, id: unknown) => {
    const ref = await connectedRepository(id)
    return openRepositoryFolder(BrowserWindow.fromWebContents(event.sender), ref.owner, ref.name)
  })
  handle(IpcChannel.RepositoryVulnerabilitiesGet, async (_event, id: unknown) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > 200) {
      throw new Error('Choose a connected repository')
    }
    return api.getRepositoryVulnerabilities(id)
  })
  handle(IpcChannel.RepositoryVulnerabilityScan, async (_event, id: unknown) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > 200) {
      throw new Error('Choose a connected repository')
    }
    await api.scanRepositoryVulnerabilities(id)
  })
  handle(
    IpcChannel.RepositoryVulnerabilityFix,
    async (_event, repoId: unknown, findingId: unknown) => {
      if (typeof repoId !== 'string' || repoId.length === 0 || repoId.length > 200) {
        throw new Error('Choose a connected repository')
      }
      if (typeof findingId !== 'string' || findingId.length === 0 || findingId.length > 200) {
        throw new Error('Choose a valid finding')
      }
      return api.fixRepositoryVulnerability(repoId, findingId)
    },
  )
  handle(IpcChannel.RepositoryConflictsGet, (_event, id: unknown) =>
    api.getRepositoryConflicts(repositoryIdOf(id)),
  )
  handle(IpcChannel.RepositoryConflictResolve, (_event, id: unknown, input: unknown) => {
    const repositoryId = repositoryIdOf(id)
    const target = ResolveConflictRequestSchema.safeParse(input)
    if (!target.success) throw new Error('Choose a pull request, or two different branches')
    return api.resolveRepositoryConflict(repositoryId, target.data)
  })
  handle(IpcChannel.RepositoryConflictSettingsGet, (_event, id: unknown) =>
    api.getRepositoryConflictSettings(repositoryIdOf(id)),
  )
  handle(IpcChannel.RepositoryConflictSettingsSet, (_event, id: unknown, input: unknown) => {
    const repositoryId = repositoryIdOf(id)
    const settings = ConflictSettingsSchema.safeParse(input)
    if (!settings.success) throw new Error('Choose whether conflicts are resolved automatically')
    return api.setRepositoryConflictSettings(repositoryId, settings.data)
  })
  handle(IpcChannel.GithubInstallGet, () => api.getGithubInstall())
  // Takes nothing from the renderer: which page opens is the API's answer, checked in main.
  handle(IpcChannel.GithubInstallOpen, () => api.openGithubInstall())
  // The renderer is untrusted: only a single owner and a single repository name get through.
  handle(IpcChannel.GithubInstallationStatus, (_event, owner: unknown, name: unknown) => {
    const repository = githubRepositoryRef(owner, name)
    return api.getGithubInstallationStatus(repository.owner, repository.name)
  })
  handle(IpcChannel.GithubAccountRepos, () => listGithubAccountRepos())
  handle(IpcChannel.GithubAccountRepoConnect, (_event, githubRepoId: unknown) => {
    if (typeof githubRepoId !== 'string' || !GITHUB_REPO_ID.test(githubRepoId)) {
      throw new Error('Choose a repository from the list.')
    }
    return openGithubAccountRepoInstall(githubRepoId)
  })
}
