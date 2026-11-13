// Binds the control tools to the calls main already makes for the window. The session token
// stays in the API client; a tool argument never chooses which account is used.
import { type ControlActions } from './agent-control.mjs'
import * as api from './api-client'
import { loadRepositoryActivity } from './repository-activity.mjs'
import { githubRepositoryRef } from './validate.mjs'

async function connected(repositoryId: string): Promise<{ owner: string; name: string }> {
  const repository = (await api.listRepositories()).find((repo) => repo.id === repositoryId)
  if (!repository) throw new Error('Repository is not connected')
  return githubRepositoryRef(repository.owner, repository.name)
}

export function desktopControlActions(): ControlActions {
  return {
    listHeals: () => api.listRuns(),
    getHeal: (id) => api.getRun(id),
    startHeal: ({ repositoryId, sourceSha }) => api.createRun({ repositoryId, sourceSha }),
    stopHeal: (id) => api.stopRun(id),
    resumeHeal: (id) => api.resumeRun(id),
    listRepositories: () => api.listRepositories(),
    repositoryActivity: async (repositoryId) => {
      const { owner, name } = await connected(repositoryId)
      return loadRepositoryActivity(owner, name)
    },
    healingSettings: () => api.listRepositoryHealSettings(),
    setHealingSettings: (repositoryId, settings) =>
      api.setRepositoryHealSettings(repositoryId, settings),
    stopAllHealing: () => api.stopAllRepositoryHealing(),
    settings: () => api.getSettings(),
    setAutoMerge: (enabled) => api.setAutoMerge(enabled),
  }
}
