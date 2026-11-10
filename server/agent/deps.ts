import { type FailureContext } from './triage.ts'
import { type RunRecorder } from './recorder.ts'

export interface PullRequestRef {
  readonly number: number
  readonly url: string
}

/**
 * Where the default branch stands against the run's base: still on it, moved on
 * to a commit whose CI is green (someone else fixed it), or moved on otherwise.
 */
export type BaseStatus = 'current' | 'superseded' | 'moved'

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
  push(branch: string): Promise<string>
  openPr(branch: string, base: string, title: string, body: string): Promise<PullRequestRef>
  /** Merges only while the PR's head is still `headSha`, the commit the sandbox passed. */
  mergePr(prNumber: number, headSha: string): Promise<void>
  /** Logs of the failed jobs only, never the whole workflow run. */
  getFailureLogs(): Promise<string>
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
  baseStatus?(defaultBranch: string): Promise<BaseStatus>
}

/** A window of a file the failure points at, so the model edits what is there. */
export interface SourceExcerpt {
  readonly path: string
  /** 1-based line number of the first line in `text`. */
  readonly startLine: number
  readonly text: string
}

export interface SandboxOutcome {
  readonly verdict: 'pass' | 'fail' | 'timeout' | 'error'
  readonly exitCode?: number
  readonly commands: readonly string[]
  /** Bounded tail of the run, fed back into the next diagnose on a failure. */
  readonly output: string
  /** Wall time of the install (when it ran) plus the tests, for `sandbox_results`. */
  readonly durationMs?: number
}

export interface Reproduction {
  /** Anything but `reproduced` means the failure was not seen here, and the run stops. */
  readonly status:
    'reproduced' | 'passed' | 'blocked' | 'install_failed' | 'missing_command' | 'timeout' | 'error'
  readonly commands: readonly string[]
  readonly output: string
  readonly durationMs?: number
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
   * Runs what failed in CI against the unpatched checkout. A patch can only be
   * shown to fix a failure the sandbox has seen, and a run that cannot see one
   * should stop before paying for a model.
   */
  reproduce?(input: { focus?: readonly string[] }): Promise<Reproduction>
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

/** The run spent its token or time allowance. Unlike a cut-off reply, a retry cannot help. */
export class RunBudgetExceededError extends Error {
  constructor(reason: string) {
    super(`Repair stopped: ${reason}.`)
    this.name = 'RunBudgetExceededError'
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
}

export type AgentDependencies = RunDependencies &
  (
    | { readonly llm: LlmProvider; readonly repair?: never }
    | { readonly repair: RepairProvider; readonly llm?: never }
  )
