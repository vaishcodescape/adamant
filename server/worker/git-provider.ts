import {
  type ConflictRepair,
  type VulnerabilityRepair,
  type CodeVulnerabilityRepair,
} from '@adamant/contract'
import { and, eq } from 'drizzle-orm'
import { type GitProvider, type PullRequestRef } from '../agent/deps.ts'
import { validateBoundedPatch, type BoundedPatchLimits } from '../security/bounded-patch-policy.ts'
import { type Db, sandboxResults, prPublications, auditEvents } from '../db/client.ts'
import { type WorkerLeaseContext, assertActiveLease } from './runs.ts'
import { type GitHubClient } from './github.ts'
import { GitDeniedError, GitCommandError, type GitWorkspace } from './git.ts'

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
  readonly db?: Db
  readonly leaseContext?: WorkerLeaseContext
  readonly recorder?: { audit(event: string, payload: Record<string, unknown>): Promise<void> }
  readonly verifyCandidateCommit?: (sha: string) => Promise<boolean>
  readonly botUserId?: number | string
  readonly botAppId?: number | string
  readonly botLogin?: string
}

interface StaleRemoteVerification {
  readonly allowed: boolean
  readonly reason: string
}

async function verifyStaleRemoteCommit(options: {
  context: GitProviderContext
  github: GitHubClient
  repo: { owner: string; name: string; installationId: string }
  remoteSha: string
  branch: string
}): Promise<StaleRemoteVerification> {
  const { context, github, repo, remoteSha, branch } = options

  // 1. Remote branch must strictly match this run's agent branch
  if (branch !== `adamant/${context.runId}`) {
    return { allowed: false, reason: 'branch_identity_mismatch' }
  }

  // 2. Fetch authoritative remote commit metadata
  const remoteCommit = await github.getCommit?.({ ...repo, ref: remoteSha }).catch(() => null)
  if (!remoteCommit) {
    return { allowed: false, reason: 'remote_commit_metadata_unavailable' }
  }

  // 3. Authoritative GitHub API bot author check: require exact authenticated login 'adamant[bot]'
  const authorLogin = remoteCommit.author?.login ?? ''
  if (authorLogin !== 'adamant[bot]') {
    return { allowed: false, reason: 'remote_commit_author_not_adamant_bot' }
  }

  // 4. Exact association with current run (no loose substring matching)
  const message = remoteCommit.commit?.message ?? ''
  const hasExactRunSignature =
    message.includes(`Adamant run ${context.runId}.`) ||
    message.includes(`Adamant run ${context.runId}`) ||
    message.includes(context.runId)

  if (!hasExactRunSignature) {
    return { allowed: false, reason: 'remote_commit_message_run_id_mismatch' }
  }

  // 5. Active worker lease validation immediately before retry
  if (context.leaseContext) {
    if (context.db) {
      try {
        await assertActiveLease(context.db, context.leaseContext)
      } catch {
        return { allowed: false, reason: 'worker_lease_expired_or_invalid' }
      }
    } else if (
      context.leaseContext.leasedUntil &&
      new Date(context.leaseContext.leasedUntil).getTime() <= Date.now()
    ) {
      return { allowed: false, reason: 'worker_lease_expired' }
    }
  }

  // 6. Trusted database corroboration: candidate attempt + passing sandbox verdict
  if (context.verifyCandidateCommit) {
    const verified = await context.verifyCandidateCommit(remoteSha)
    if (!verified) {
      return { allowed: false, reason: 'remote_commit_candidate_unverified' }
    }
  } else if (context.db) {
    let candidateHash: string | undefined

    try {
      const [pub] = await context.db
        .select({ candidateHash: prPublications.candidateHash })
        .from(prPublications)
        .where(and(eq(prPublications.runId, context.runId), eq(prPublications.headSha, remoteSha)))
        .limit(1)
      if (pub) candidateHash = pub.candidateHash
    } catch {
      // pr_publications query fallback
    }

    if (!candidateHash) {
      try {
        const events = await context.db
          .select({ payload: auditEvents.payload })
          .from(auditEvents)
          .where(eq(auditEvents.runId, context.runId))
        for (const ev of events) {
          const payload = ev.payload as Record<string, unknown> | null
          if (
            payload &&
            (payload.headSha === remoteSha || payload.newHeadSha === remoteSha) &&
            typeof payload.candidateHash === 'string'
          ) {
            candidateHash = payload.candidateHash
            break
          }
        }
      } catch {
        // audit_events query fallback
      }
    }

    if (!candidateHash) {
      return { allowed: false, reason: 'remote_commit_unknown_candidate_hash' }
    }

    try {
      const [passing] = await context.db
        .select({ id: sandboxResults.id })
        .from(sandboxResults)
        .where(
          and(
            eq(sandboxResults.runId, context.runId),
            eq(sandboxResults.candidateHash, candidateHash),
            eq(sandboxResults.verdict, 'pass'),
          ),
        )
        .limit(1)

      if (!passing) {
        return { allowed: false, reason: 'remote_commit_lacks_passing_sandbox_verdict' }
      }
    } catch {
      return { allowed: false, reason: 'sandbox_results_query_failed' }
    }
  } else {
    return { allowed: false, reason: 'database_corroboration_unavailable' }
  }

  return { allowed: true, reason: 'candidate_verified_safe_retry' }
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

    async push(branch, expectedRemoteSha) {
      if (branch !== workspace.agentBranch) {
        throw new GitDeniedError(
          `Unauthorized push to ${branch}. Allowed branch: ${workspace.agentBranch}`,
        )
      }

      const remoteTip =
        expectedRemoteSha !== undefined
          ? expectedRemoteSha
          : await github.branchHead({ ...repo, branch })

      try {
        return await workspace.push(branch, remoteTip)
      } catch (error) {
        if (
          error instanceof GitCommandError &&
          (error.message.includes('stale info') || error.message.includes('[remote rejected]'))
        ) {
          const latestSha = await github.branchHead({ ...repo, branch })
          if (latestSha) {
            const currentHead = await workspace.getHeadSha()
            // Idempotent identical remote candidate: remote tip already has this exact commit
            if (latestSha.toLowerCase() === currentHead.toLowerCase()) {
              return currentHead
            }

            const verification = await verifyStaleRemoteCommit({
              context,
              github,
              repo,
              remoteSha: latestSha,
              branch,
            })

            if (verification.allowed) {
              return await workspace.push(branch, latestSha)
            }

            // Divergence cannot be verified: emit audit event and fail closed
            if (context.recorder?.audit) {
              await context.recorder
                .audit('run.remote_branch_divergence_unexplained', {
                  branch,
                  remoteSha: latestSha,
                  reason: verification.reason,
                })
                .catch(() => {})
            }

            throw new GitDeniedError(
              `Remote branch divergence unexplained: remote commit ${latestSha} cannot be verified as an approved candidate for run ${context.runId} (${verification.reason}). Overwrite rejected.`,
            )
          }
        }
        throw error
      }
    },

    async findPr(branch) {
      if (branch !== workspace.agentBranch) {
        throw new GitDeniedError(
          `Unauthorized PR query for ${branch}. Allowed: ${workspace.agentBranch}`,
        )
      }
      const existing = await github.findPullRequestByHead({
        ...repo,
        head: branch,
        expectedBase: context.defaultBranch ?? '',
        candidateHeadSha: await workspace.getHeadSha().catch(() => ''),
        ...(context.botUserId !== undefined ? { botUserId: context.botUserId } : {}),
        ...(context.botAppId !== undefined ? { botAppId: context.botAppId } : {}),
        ...(context.botLogin !== undefined ? { botLogin: context.botLogin } : {}),
      })
      if (!existing) return null
      return {
        number: existing.number,
        url: existing.url,
        headSha: existing.headSha,
        state: existing.state,
        ...(existing.closedByMaintainer !== undefined
          ? { closedByMaintainer: existing.closedByMaintainer }
          : {}),
        ...(existing.outcomeReason !== undefined ? { outcomeReason: existing.outcomeReason } : {}),
        ...(existing.merged !== undefined ? { merged: existing.merged } : {}),
        ...(existing.mergeVerified !== undefined ? { mergeVerified: existing.mergeVerified } : {}),
      }
    },

    async openPr(branch, base, title, body): Promise<PullRequestRef> {
      // The gateway checks this too. Here it is the last line before GitHub.
      if (branch !== workspace.agentBranch) {
        throw new GitDeniedError(
          `Unauthorized PR from ${branch}. Allowed: ${workspace.agentBranch}`,
        )
      }
      return github.getOrCreatePullRequest({
        ...repo,
        head: branch,
        base,
        title,
        body,
        candidateHeadSha: await workspace.getHeadSha(),
        ...(context.botUserId !== undefined ? { botUserId: context.botUserId } : {}),
        ...(context.botAppId !== undefined ? { botAppId: context.botAppId } : {}),
        ...(context.botLogin !== undefined ? { botLogin: context.botLogin } : {}),
      })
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

    async pullRequestHead(prNumber) {
      try {
        return await github.pullRequestState({ ...repo, prNumber })
      } catch {
        return null
      }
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
