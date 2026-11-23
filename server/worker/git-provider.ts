import {
  type ConflictRepair,
  type VulnerabilityRepair,
  type CodeVulnerabilityRepair,
} from '@adamant/contract'
import { type GitProvider, type PullRequestRef } from '../agent/deps.ts'
import { type GitHubClient, GitHubApiError } from './github.ts'
import { GitDeniedError, type GitWorkspace } from './git.ts'

/** Detects GitHub secondary rate limit responses from error messages. */
function isSecondaryRateLimit(message: string): boolean {
  const lower = message.toLowerCase()
  return lower.includes('secondary rate limit') || lower.includes('rate limit exceeded')
}

/** Detects transient native fetch errors: network failures and timeout abortions. */
function isTransientNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true // DNS failure, connection refused, TLS errors
  if (
    error instanceof DOMException &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  )
    return true
  return false
}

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
  /** The branch the heal's pull request targets; without it the base is not re-checked. */
  readonly defaultBranch?: string
  readonly conflictRepair?: ConflictRepair
  readonly vulnerabilityRepair?: VulnerabilityRepair
  /** Set when this run repairs a source-code vulnerability found by the CWE scanner. */
  readonly codeVulnerabilityRepair?: CodeVulnerabilityRepair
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
      if (context.conflictRepair) await workspace.fetchConflictHistory(context.conflictRepair)
      else await workspace.fetchSha(context.baseSha)
    },

    async checkout(sha) {
      await workspace.checkout(sha)
      if (context.conflictRepair) await workspace.prepareConflictSnapshot(context.conflictRepair)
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
        ...(context.conflictRepair ? { preserveMergeHistory: true } : {}),
        commitTitle: `Adamant run ${context.runId} (#${prNumber})`,
      })
    },

    async baseBranchHead() {
      // A conflict repair is based on the pull request's own branch, not the default branch.
      if (context.conflictRepair || !context.defaultBranch) return null
      return github.branchHead({ ...repo, branch: context.defaultBranch })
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
      if (context.conflictRepair) {
        const repair = context.conflictRepair
        const what =
          repair.prNumber === undefined
            ? `merging ${repair.targetBranch} into ${repair.sourceBranch}`
            : `PR #${String(repair.prNumber)}`
        const untouched =
          repair.prNumber === undefined
            ? `neither branch is changed by this run`
            : `the original PR is never merged by this run`
        return `Error: merge conflicts in ${what}. The private checkout is the three-way merge of ${repair.sourceBranch} (${repair.sourceSha}) and ${repair.targetBranch} (${repair.targetSha}). Read the conflicted files, resolve all <<<<<<< and >>>>>>> markers while preserving both branches' intended behavior, and return the smallest complete diff against this snapshot. Do not change tests or CI to hide failures. The verified fix PR targets ${repair.sourceBranch}; ${untouched}.`
      }
      if (context.vulnerabilityRepair)
        return `Error: vulnerability in ${context.vulnerabilityRepair.packageName}. Advisory ${context.vulnerabilityRepair.advisoryId} reports installed version ${context.vulnerabilityRepair.installedVersion} is vulnerable. Upgrade ${context.vulnerabilityRepair.packageName} to at least ${context.vulnerabilityRepair.fixedVersion}. Return the minimal diff fixing the dependency lockfile and related manifests.`
      if (context.codeVulnerabilityRepair) {
        const r = context.codeVulnerabilityRepair
        const lineInfo = r.affectedLine !== undefined ? ` at line ${r.affectedLine}` : ''
        return (
          `Error: source-code vulnerability ${r.cweId} detected in ${r.affectedFile}${lineInfo}. ` +
          `Advisory ${r.advisoryId} indicates a path traversal risk (CWE-22). ` +
          `Read ${r.affectedFile} and fix the unsafe filesystem operation so that the resolved ` +
          `path is verified to be inside the intended base directory before reading or writing. ` +
          `Use path.resolve() and path.relative() to verify containment: ` +
          `the relative path must not be empty-string absolute, equal to '..', ` +
          `or start with '..' followed by a path separator. ` +
          `Return the minimal diff. Do not change tests or CI to hide failures.`
        )
      }
      return github.failedJobLogs({ ...repo, headSha: context.baseSha })
    },

    /**
     * Re-checks GitHub for the PR this run is repairing. Only conflict runs have a
     * repair to check; for them the conflict data was captured at queue time and
     * may have gone stale while the run waited, so it must be re-validated before
     * each attempt instead of trusted.
     *
     * Retries on transient failures (rate limits, 5xx, secondary rate limits,
     * network errors, request timeouts) with exponential backoff.
     * Fails closed on permanent errors, validation failures, auth failures,
     * permission failures, or after retries exhaust.
     */
    async conflictStillActive() {
      const repair = context.conflictRepair
      if (!repair) throw new Error('conflictStillActive called on a run with no conflict repair')

      // Two branches merged with no pull request: the request pinned both heads, and their
      // three-way merge cannot stop conflicting. There is no mergeable flag to re-read.
      if (repair.prNumber === undefined) return true

      const MAX_ATTEMPTS = 3
      const BASE_DELAY_MS = 500

      async function attempt(attemptNumber: number, prNumber: number): Promise<boolean> {
        try {
          const pr = await github.pullRequestState({ ...repo, prNumber })
          // A merged or closed PR has nothing left to repair; GitHub stops computing mergeable for it.
          if (pr.merged || pr.state !== 'open') return false
          // mergeable: null or undefined means GitHub has not determined the mergeability
          // state yet (or the field was absent) and must be treated as unknown (fail closed),
          // not as proof that the conflict is gone.
          if (pr.mergeable == null)
            throw new Error(
              `GitHub has not evaluated the merge state of PR #${prNumber} yet (mergeable is ${String(pr.mergeable)}); cannot tell whether the conflict is still active.`,
            )
          return pr.mergeable === false
        } catch (error) {
          if (error instanceof GitHubApiError) {
            // Retry on: 429 (rate limit), 5xx (server errors), 403 with secondary rate limit message
            const isRetryable =
              error.status === 429 ||
              error.status >= 500 ||
              (error.status === 403 && isSecondaryRateLimit(error.message))
            if (isRetryable && attemptNumber < MAX_ATTEMPTS) {
              const delayMs = BASE_DELAY_MS * 2 ** (attemptNumber - 1)
              await new Promise((resolve) => setTimeout(resolve, delayMs))
              return attempt(attemptNumber + 1, prNumber)
            }
          } else if (isTransientNetworkError(error)) {
            // Retry on transient network errors (DNS, connection refused, TLS) and timeout abortions
            if (attemptNumber < MAX_ATTEMPTS) {
              const delayMs = BASE_DELAY_MS * 2 ** (attemptNumber - 1)
              await new Promise((resolve) => setTimeout(resolve, delayMs))
              return attempt(attemptNumber + 1, prNumber)
            }
          }
          throw error
        }
      }

      return attempt(1, repair.prNumber)
    },
  }
}
