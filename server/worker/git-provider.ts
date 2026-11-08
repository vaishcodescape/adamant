import { type GitProvider, type PullRequestRef } from '../agent/deps.ts'
import { type GitHubClient } from './github.ts'
import { GitDeniedError, type GitWorkspace } from './git.ts'

/**
 * The concrete GitProvider: a per-run worktree for the code, the GitHub App
 * for pull requests and logs. Scope comes from the run record passed in here,
 * never from anything the model produced.
 */
export interface GitProviderContext {
  readonly runId: string
  readonly owner: string
  readonly name: string
  readonly installationId: string
  readonly baseSha: string
}

export function createGitHubGitProvider(
  context: GitProviderContext,
  workspace: GitWorkspace,
  github: GitHubClient,
): GitProvider {
  const repo = {
    installationId: context.installationId,
    owner: context.owner,
    name: context.name,
  }

  return {
    async fetch() {
      await workspace.init()
      await workspace.fetchSha(context.baseSha)
    },

    async checkout(sha) {
      await workspace.checkout(sha)
    },

    async applyPatch(patch) {
      await workspace.applyPatch(patch)
    },

    async commit(message) {
      await workspace.commitCandidate(message)
    },

    async push(branch) {
      return workspace.push(branch)
    },

    async openPr(branch, base, title, body): Promise<PullRequestRef> {
      // The gateway checks this too. Here it is the last line before GitHub.
      if (branch !== workspace.agentBranch) {
        throw new GitDeniedError(
          `Unauthorized PR from ${branch}. Allowed: ${workspace.agentBranch}`,
        )
      }
      return github.createPullRequest({ ...repo, head: branch, base, title, body })
    },

    async mergePr(prNumber, headSha) {
      await github.mergePullRequest({
        ...repo,
        prNumber,
        headRef: workspace.agentBranch,
        headSha,
        commitTitle: `Adamant run ${context.runId} (#${prNumber})`,
      })
    },

    async readFile(fromLog) {
      return workspace.readFile(fromLog)
    },

    async resetToBase() {
      await workspace.resetToBase()
    },

    async listFiles() {
      return workspace.listFiles()
    },

    async search(text) {
      return workspace.search(text)
    },

    async getFailureLogs() {
      return github.failedJobLogs({ ...repo, headSha: context.baseSha })
    },

    async baseStatus(defaultBranch) {
      return github.baseStatus({ ...repo, branch: defaultBranch, baseSha: context.baseSha })
    },
  }
}
