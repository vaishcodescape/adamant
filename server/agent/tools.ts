import { type GitProvider, type PullRequestRef } from './deps.ts'
import {
  dependencyRepairViolations,
  patchPolicyViolations,
  settingsFilesIn,
  settingsViolations,
} from './patch-policy.ts'
import { type RunRecorder } from './recorder.ts'
import {
  validateBoundedPatch,
  DEFAULT_BOUNDED_PATCH_LIMITS,
  type BoundedPatchLimits,
} from '../security/bounded-patch-policy.ts'

/**
 * The gateway between the graph and anything that touches GitHub. Every call
 * is on the allowlist below, scoped to this run, and written to
 * `tool_invocations` with its arguments redacted. A call that is not on the
 * list fails closed. Rules: docs/backend-architecture.md#agent-tools.
 */
export const ALLOWED_GIT_TOOLS = [
  'git_fetch',
  'git_checkout',
  'git_apply_patch',
  'git_commit',
  'git_push',
  'open_pull_request',
  'merge_pull_request',
  'get_failure_logs',
  'git_read_file',
  'git_list_files',
  'git_search',
  'git_reset',
  'conflict_still_active',
] as const

export type GitToolName = (typeof ALLOWED_GIT_TOOLS)[number]

const allowed = new Set<string>(ALLOWED_GIT_TOOLS)

export class ToolDeniedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolDeniedError'
  }
}

function refuseIfAny(reasons: readonly string[]): void {
  if (reasons.length === 0) return
  throw new ToolDeniedError(
    `Patch refused: ${reasons.join('; ')}. Fix the code under test; deleting, skipping or excluding tests, silencing checks, and changing CI, scripts or install configuration, is left to a person.`,
  )
}

export interface SecureGitClientOptions {
  readonly kind?: string | undefined
  readonly limits?: BoundedPatchLimits | undefined
  /**
   * A dependency upgrade (kind `security`, but a package bump). It must edit manifests and
   * lockfiles, which the bounded source-code policy forbids, so that policy does not apply.
   */
  readonly dependencyRepair?: boolean | undefined
}

export class SecureGitClient {
  private readonly git: GitProvider
  private readonly runId: string
  private readonly recorder: RunRecorder
  readonly kind?: string | undefined
  readonly limits?: BoundedPatchLimits | undefined
  readonly dependencyRepair?: boolean | undefined

  constructor(
    git: GitProvider,
    runId: string,
    recorder: RunRecorder,
    options: SecureGitClientOptions = {},
  ) {
    if (!runId) {
      throw new Error('Run ID is required to construct the git tool gateway.')
    }
    this.git = git
    this.runId = runId
    this.recorder = recorder
    this.kind = options.kind
    this.limits = options.limits
    this.dependencyRepair = options.dependencyRepair
  }

  /** The only branch this run may write. Computed here, never passed by the model. */
  get agentBranch(): string {
    return `adamant/${this.runId}`
  }

  async fetch(repo: { owner: string; name: string }): Promise<void> {
    await this.guarded('git_fetch', { ...repo }, () => this.git.fetch(repo))
  }

  async checkout(sha: string): Promise<void> {
    await this.guarded('git_checkout', { sha }, () => this.git.checkout(sha))
  }

  /** Refuses a diff that hides a failure instead of fixing it; see patch-policy.ts and bounded-patch-policy.ts. */
  async applyPatch(patch: string, options?: SecureGitClientOptions): Promise<void> {
    await this.guarded('git_apply_patch', { bytes: patch.length }, async () => {
      const isSecurity = (options?.kind ?? this.kind) === 'security'
      const isDependency = options?.dependencyRepair ?? this.dependencyRepair ?? false
      if (isDependency) {
        const reasons = dependencyRepairViolations(patch)
        if (reasons.length > 0) {
          throw new ToolDeniedError(
            `Patch refused: ${reasons.join('; ')}. A dependency repair may only change the manifest and lockfile.`,
          )
        }
      }
      if (isSecurity && !isDependency) {
        const effectiveLimits = options?.limits ?? this.limits ?? DEFAULT_BOUNDED_PATCH_LIMITS
        const bounded = validateBoundedPatch(patch, effectiveLimits)
        if (!bounded.valid) {
          const reasons = bounded.errors.map((e) => `[${e.code}] ${e.message}`)
          throw new ToolDeniedError(
            `Patch refused by bounded security policy: ${reasons.join('; ')}. Security patches must touch at most ${effectiveLimits.maxFiles} files, change at most ${effectiveLimits.maxLines} lines, and cannot modify tests, configs, CI workflows, or security infrastructure.`,
          )
        }
      }

      refuseIfAny(patchPolicyViolations(patch))
      const settings = settingsFilesIn(patch)
      if (settings.length === 0) return this.git.applyPatch(patch)

      // In these files a line may be a dependency (allowed) or a script (not),
      // and only the whole file says which, so it is read on both sides.
      await this.git.resetToBase()
      const before = await this.readExactly(settings.map((file) => file.before))
      await this.git.applyPatch(patch)
      const after = await this.readExactly(settings.map((file) => file.after))
      const reasons = settings.flatMap((file, index) =>
        settingsViolations(
          file.after ?? file.before ?? '',
          before[index] ?? null,
          after[index] ?? null,
        ),
      )
      if (reasons.length > 0) {
        await this.git.resetToBase()
        refuseIfAny(reasons)
      }
    })
  }

  /** Each file's text, or null when absent. readFile falls back to a shorter suffix; that is not this file. */
  private async readExactly(paths: readonly (string | null)[]): Promise<(string | null)[]> {
    const texts: (string | null)[] = []
    for (const path of paths) {
      const file = path === null ? null : await this.git.readFile(path)
      texts.push(file !== null && file.path === path ? file.text : null)
    }
    return texts
  }

  async commit(message: string): Promise<void> {
    await this.guarded('git_commit', { message }, () => this.git.commit(message))
  }

  /** Resolves to the pushed commit, which the caller records with the PR. */
  async push(branch: string, expectedRemoteSha?: string | null): Promise<string> {
    return this.guarded('git_push', { branch }, async () => {
      this.assertAgentBranch(branch, `Unauthorized push attempt to branch ${branch}.`)
      await this.assertSandboxPassed('push')
      return this.git.push(branch, expectedRemoteSha)
    })
  }

  async openPr(branch: string, base: string, title: string, body: string): Promise<PullRequestRef> {
    return this.guarded('open_pull_request', { branch, base, title }, async () => {
      this.assertAgentBranch(branch, `Unauthorized PR attempt from branch ${branch}.`)
      if (base === branch) {
        throw new ToolDeniedError('A pull request cannot target its own head branch.')
      }
      await this.assertSandboxPassed('open a pull request')
      return this.git.openPr(branch, base, title, body)
    })
  }

  async findPr(branch: string): Promise<PullRequestRef | null> {
    this.assertAgentBranch(branch, `Unauthorized PR query for branch ${branch}.`)
    return this.git.findPr ? this.git.findPr(branch) : null
  }

  /**
   * Merges this run's pull request and nothing else. Every gate (the sandbox
   * verdict, the PR number, the tested head commit) is read back from the
   * recorder rather than taken from graph state, so anything in memory that was
   * never persisted cannot merge anything.
   * `expectedPrNumber` is the caller's own view, cross-checked against it.
   */
  async mergePr(prNumber: number, expectedPrNumber: number | null): Promise<void> {
    await this.guarded('merge_pull_request', { prNumber, expectedPrNumber }, async () => {
      if (!expectedPrNumber || prNumber !== expectedPrNumber) {
        throw new ToolDeniedError(
          `Cannot merge PR ${prNumber}. It does not match the PR opened for this run.`,
        )
      }

      await this.assertSandboxPassed(`merge PR ${prNumber}`)

      // A run may only merge a PR it is recorded as having opened. Treating a
      // missing row as permission would let a merge through for a PR this run
      // never published.
      const published = await this.recorder.publishedPrNumber()
      if (published === null) {
        throw new ToolDeniedError(
          `Cannot merge PR ${prNumber}. This run published no pull request.`,
        )
      }
      if (published !== prNumber) {
        throw new ToolDeniedError(
          `Cannot merge PR ${prNumber}. This run published PR ${published}.`,
        )
      }

      // The sandbox passed one commit. Anything pushed to the branch after it
      // (by a person or another process) was never tested, so the merge is
      // pinned to the recorded head and refused without one.
      const headSha = await this.recorder.publishedHeadSha()
      if (!headSha) {
        throw new ToolDeniedError(
          `Cannot merge PR ${prNumber}. No tested head commit is recorded for it.`,
        )
      }

      await this.git.mergePr(prNumber, headSha)
    })
  }

  async getFailureLogs(): Promise<string> {
    return this.guarded('get_failure_logs', {}, () => this.git.getFailureLogs())
  }

  /** Read-only and confined to the run's worktree by the provider. Content is not logged. */
  async readFile(fromLog: string): Promise<{ path: string; text: string } | null> {
    return this.guarded('git_read_file', { path: fromLog }, () => this.git.readFile(fromLog))
  }

  /** Undoes a candidate the agent tried, so its next read sees the original code. */
  async resetToBase(): Promise<void> {
    await this.guarded('git_reset', {}, () => this.git.resetToBase())
  }

  async listFiles(): Promise<string[]> {
    return this.guarded('git_list_files', {}, () => this.git.listFiles())
  }

  /** The text is logged; matches are not, as file contents are not. */
  async search(text: string): Promise<string> {
    return this.guarded('git_search', { text }, () => this.git.search(text))
  }

  async conflictStillActive(): Promise<boolean> {
    return this.guarded('conflict_still_active', {}, () => this.git.conflictStillActive())
  }

  /** Named dispatch for anything that reaches the gateway by name. Fails closed. */
  async invoke(tool: string): Promise<never> {
    if (!allowed.has(tool)) {
      const error = new ToolDeniedError(`Unknown tool ${tool} is not on the allowlist.`)
      await this.recorder.toolInvocation({
        tool,
        args: {},
        outcome: 'denied',
        errorMessage: error.message,
        startedAt: new Date(),
      })
      throw error
    }
    throw new Error(`Call ${tool} through its typed method on SecureGitClient.`)
  }

  /** Read back from `sandbox_results`, not from graph state. */
  private async assertSandboxPassed(action: string): Promise<void> {
    const verdict = await this.recorder.latestSandboxVerdict()
    if (verdict !== 'pass') {
      throw new ToolDeniedError(`Cannot ${action} without a passing sandbox result.`)
    }
  }

  private assertAgentBranch(branch: string, message: string): void {
    if (branch !== this.agentBranch) {
      throw new ToolDeniedError(`${message} Allowed branch: ${this.agentBranch}`)
    }
  }

  private async guarded<T>(
    tool: GitToolName,
    args: Record<string, unknown>,
    call: () => Promise<T>,
  ): Promise<T> {
    const startedAt = new Date()

    if (!allowed.has(tool)) {
      await this.record(tool, args, 'denied', startedAt, `Tool ${tool} is not on the allowlist.`)
      throw new ToolDeniedError(`Tool ${tool} is not on the allowlist.`)
    }

    try {
      const result = await call()
      await this.record(tool, args, 'ok', startedAt)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const outcome = error instanceof ToolDeniedError ? 'denied' : 'error'
      await this.record(tool, args, outcome, startedAt, message)
      throw error
    }
  }

  private async record(
    tool: string,
    args: Record<string, unknown>,
    outcome: 'ok' | 'error' | 'denied',
    startedAt: Date,
    errorMessage?: string,
  ): Promise<void> {
    await this.recorder.toolInvocation({
      tool,
      args: { ...args, runId: this.runId },
      outcome,
      startedAt,
      ...(errorMessage === undefined ? {} : { errorMessage }),
    })
  }
}
