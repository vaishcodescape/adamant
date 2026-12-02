import { type FailureContext } from './triage.ts'
import { type RunRecorder } from './recorder.ts'
import { type FaultInjector } from '../shared/fault-injection.ts'

export interface PullRequestRef {
  readonly number: number
  readonly url: string
  readonly headSha?: string | undefined
  readonly state?: 'open' | 'closed' | undefined
  readonly closedByMaintainer?: boolean | undefined
  readonly outcomeReason?: string | undefined
  readonly created?: boolean | undefined
  readonly reopened?: boolean | undefined
  readonly merged?: boolean | undefined
  readonly mergeVerified?: boolean | undefined
}

export interface GitProvider {
  fetch(repo: { owner: string; name: string }): Promise<void>
  checkout(sha: string): Promise<void>
  /**
   * Reset the worktree to the checked-out base, then apply this diff. Resetting
   * first is what makes a second attempt independent of the first; a diff that
   * does not apply rejects here rather than reaching the sandbox.
   */
  applyPatch(patch: string): Promise<void>
  commit(message: string): Promise<void>
  /** Resolves to the commit SHA that was pushed. */
  push(branch: string, expectedRemoteSha?: string | null): Promise<string>
  openPr(branch: string, base: string, title: string, body: string): Promise<PullRequestRef>
  /** Queries existing pull request for the branch without attempting creation or reopening. */
  findPr?(branch: string): Promise<PullRequestRef | null>
  /** Merges only while the PR's head is still `headSha`, the commit the sandbox passed. */
  mergePr(prNumber: number, headSha: string): Promise<void>
  /**
   * The pull request as GitHub reports it now. Null when the read fails. Used after a merge
   * error to tell a landed, tested head from a refusal.
   */
  pullRequestHead?(prNumber: number): Promise<{
    merged: boolean
    state: string
    headSha: string
    headRef: string
    headRepoFullName: string | null
  } | null>
  /**
   * The newest commit on the default branch now, or null when it cannot be told. Absent where a
   * run does not target the default branch.
   */
  baseBranchHead?(): Promise<string | null>
  /** Logs of the failed jobs only, never the whole workflow run. */
  getFailureLogs(): Promise<string>

  /**
   * Re-validates that the PR this run is repairing still has merge conflicts.
   * Only conflict runs call this; it exists so the graph can re-check GitHub
   * before each attempt instead of trusting conflict data captured at queue
   * time, which may have gone stale while the run was waiting.
   *
   * Returns true when the PR is still CONFLICTING, false when GitHub reports it
   * clean or merged, and throws when GitHub state is unknown or unavailable.
   */
  conflictStillActive(): Promise<boolean>
  /**
   * A file from the run's checkout, located by a path as a CI log prints it.
   * Confined to the worktree; null when nothing there matches.
   */
  readFile(fromLog: string): Promise<{ path: string; text: string } | null>
  /** Back to the checked-out base with no candidate applied. */
  resetToBase(): Promise<void>
  /** Tracked files in the run's checkout. */
  listFiles(): Promise<string[]>
  /** Lines of tracked files containing `text` literally, as `path:line:content`. */
  search(text: string): Promise<string>
}

/** A window of a file the failure points at, so the model edits what is there. */
export interface SourceExcerpt {
  readonly path: string
  /** 1-based line number of the first line in `text`. */
  readonly startLine: number
  readonly text: string
}

export interface FailedCommand {
  readonly script: string
  readonly command: string
  readonly workdir: string
}

export interface FailedChecks {
  readonly commands: readonly FailedCommand[]
  readonly blocked: readonly string[]
  readonly installFailed: boolean
  readonly environment?: string | null
  readonly isDeploy?: boolean
  /** The failed workflow that made this a deploy, so its next run on the default branch can settle the heal. */
  readonly deployWorkflow?: DeployWorkflow
  /** The failed steps could not be read (a GitHub error), which says nothing about whether they can run. */
  readonly unreadable?: boolean
}

export interface DeployWorkflow {
  readonly path: string
  readonly name: string | null
}

export interface SandboxOutcome {
  readonly verdict: 'pass' | 'fail' | 'timeout' | 'error'
  readonly exitCode?: number
  readonly commands: readonly string[]
  /** Bounded tail of the run, fed back into the next diagnose on a failure. */
  readonly output: string
  /** Wall time of the install (when it ran) plus the tests, for `sandbox_results`. */
  readonly durationMs?: number
  readonly unverifiedSecurity?: boolean
  readonly oracleStatus?: 'passed' | 'failed' | 'inconclusive' | 'pending' | null
  /**
   * The dependency install failed on the unchanged code, so the checks never ran. Set only on
   * an `error`: it is a statement about the sandbox and the repository, never about a candidate.
   */
  readonly baseInstallFailed?: boolean
}

export interface SandboxProvider {
  /**
   * The candidate is already applied to the workspace by `applyPatch`. `focus`
   * names failing tests to run first; the full suite alone decides a pass.
   */
  runValidation(input: {
    attemptNumber: number
    candidateHash: string
    focus?: readonly string[]
  }): Promise<SandboxOutcome>
  /**
   * Fast check for exploratory patch trials during repair (e.g. try_patch).
   * Runs dependency installation, focused failing tests, and failed CI step commands,
   * but NOT the full test suite. Never records a pass to sandbox_results.
   */
  quickCheck?(input: { candidateHash: string; focus?: readonly string[] }): Promise<SandboxOutcome>
  /**
   * Installs dependencies now, if they are not already, so a repair can start it beside the
   * agent's first turn instead of waiting for it later. Never throws: a failed install is
   * reported again by the next check.
   *
   * Call it on the unchanged code, with no candidate applied. An install that fails here is
   * then known not to be a candidate's doing, and the checks after it say so.
   */
  prepare?(): Promise<void>
  /**
   * Runs only the named failing tests on the workspace as it is, for the agent's own loop. Null
   * when no focused command can be built for this runner; the full validation still decides.
   */
  check?(focus: readonly string[]): Promise<SandboxOutcome | null>
  /**
   * Runs failing checks on the unchanged code before repairing to confirm the failure.
   * Runs dependency installation, focused failing tests if available, then failed CI steps.
   * Does NOT run the full test suite. Returns null if neither focused tests nor failed CI steps
   * can be identified. Never records a pass to sandbox_results.
   */
  reproduce?(focus?: readonly string[]): Promise<SandboxOutcome | null>
  /**
   * The failed CI checks (commands, blocked reasons, and deploy classification) loaded for this run.
   */
  failedChecks?(): Promise<FailedChecks>
  /**
   * Why the sandbox cannot run anything now (Docker is down, its image will not pull), or null
   * when it can. Asked before a repair, so a heal waits instead of paying for an untestable fix.
   */
  unavailable?(): Promise<string | null>
}

export interface PreviousAttempt {
  readonly attemptNumber: number
  readonly patch: string
  /** Why it did not hold: sandbox output, or the reason the diff was rejected. */
  readonly failure: string
}

/**
 * The model stopped before it finished (output limit, content filter). The
 * text is not usable as a diff, so a provider throws this rather than return
 * the fragment; patchNode spends the attempt on it and tells the model why.
 */
export class LlmTruncatedError extends Error {
  constructor(reason: string) {
    super(`The model reply was cut off before it finished (${reason}).`)
    this.name = 'LlmTruncatedError'
  }
}

export interface LlmProvider {
  diagnose(input: {
    failure: FailureContext
    sources: readonly SourceExcerpt[]
    previousAttempt: PreviousAttempt | null
  }): Promise<string>
  plan(input: {
    failure: FailureContext
    sources: readonly SourceExcerpt[]
    diagnostics: string
  }): Promise<string>
  patch(input: {
    failure: FailureContext
    sources: readonly SourceExcerpt[]
    diagnostics: string
    plan: string
    previousAttempt: PreviousAttempt | null
  }): Promise<string>
}

export interface RepairProvider {
  repair(input: {
    failure: FailureContext
    sources: readonly SourceExcerpt[]
    previousAttempt: PreviousAttempt | null
    reproduction?: string | null
    kind?: 'ci' | 'cd' | 'security' | 'conflict'
  }): Promise<{ diagnosis: string; plan: string; patch: string }>
}

interface RunDependencies {
  readonly git: GitProvider
  readonly sandbox: SandboxProvider
  readonly recorder: RunRecorder
  /**
   * Read just before the merge, so a mode switched mid-heal still counts. False leaves
   * the PR open for review. Absent means merge, as the product does by default.
   */
  readonly autoMerge?: () => Promise<boolean>
  /**
   * Updates the run kind ('ci', 'cd', 'security', 'conflict') in the database.
   */
  readonly setRunKind?: (kind: 'ci' | 'cd' | 'security' | 'conflict') => Promise<void>
  /** Test-only deterministic fault injection hook (no-op in production). */
  readonly faultInjector?: FaultInjector | undefined
}

export type AgentDependencies = RunDependencies &
  (
    | { readonly llm: LlmProvider; readonly repair?: never }
    | { readonly repair: RepairProvider; readonly llm?: never }
  )
