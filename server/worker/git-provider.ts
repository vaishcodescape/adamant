import {
  type ConflictRepair,
  type VulnerabilityRepair,
  type CodeVulnerabilityRepair,
} from '@adamant/contract'
import { type GitProvider, type PullRequestRef } from '../agent/deps.ts'
import { validateBoundedPatch, type BoundedPatchLimits } from '../security/bounded-patch-policy.ts'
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
  /** The branch the heal's pull request targets; without it the base is not re-checked. */
  readonly defaultBranch?: string
  readonly kind?: 'ci' | 'cd' | 'security' | 'conflict'
  readonly conflictRepair?: ConflictRepair
  readonly vulnerabilityRepair?: VulnerabilityRepair
  /** Set when this run repairs a source-code vulnerability found by the CWE scanner. */
  readonly codeVulnerabilityRepair?: CodeVulnerabilityRepair
  readonly limits?: BoundedPatchLimits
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
      // The bounded source-code policy is for code vulnerabilities. A dependency upgrade has to
      // edit manifests and lockfiles, which that policy forbids, so it is not held to it.
      if (
        context.codeVulnerabilityRepair ||
        (context.kind === 'security' && !context.vulnerabilityRepair)
      ) {
        const bounded = validateBoundedPatch(patch, context.limits)
        if (!bounded.valid) {
          throw new GitDeniedError(
            `GitProvider defense-in-depth refusal: ${bounded.errors.map((e) => `[${e.code}] ${e.message}`).join('; ')}`,
          )
        }
      }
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
     * Throws when GitHub state is unknown or unavailable, so the graph fails
     * closed rather than quietly completing a run on stale data.
     */
    async conflictStillActive() {
      const repair = context.conflictRepair
      if (!repair) throw new Error('conflictStillActive called on a run with no conflict repair')
      // Two branches merged with no pull request: the request pinned both heads, and their
      // three-way merge cannot stop conflicting. There is no mergeable flag to re-read.
      if (repair.prNumber === undefined) return true
      const pr = await github.pullRequestState({ ...repo, prNumber: repair.prNumber })
      // A merged or closed PR has nothing left to repair; GitHub stops computing mergeable for it.
      if (pr.merged || pr.state !== 'open') return false
      // mergeable: null or undefined means GitHub has not determined the mergeability
      // state yet (or the field was absent) and must be treated as unknown (fail closed),
      // not as proof that the conflict is gone.
      if (pr.mergeable == null)
        throw new Error(
          `GitHub has not evaluated the merge state of PR #${repair.prNumber} yet (mergeable is ${String(pr.mergeable)}); cannot tell whether the conflict is still active.`,
        )
      return pr.mergeable === false
    },
  }
}
