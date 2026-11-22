// No React and no DOM, so node:test loads it as it is. The contract import is types only.
import type {
  ConflictResolution,
  RepositoryActivity,
  RepositoryHealStatus,
  RunSummary,
} from '@adamant/desktop-contract'

type PullRequest = RepositoryActivity['pullRequests'][number]

/**
 * Where a conflicting pull request stands with the agent that repairs it:
 * - `waiting`: healing is on, and the worker picks the pull request up on its next sync, or
 *   waits for a person to ask when the repository's auto-resolve is off
 * - `stopped`: healing is stopped for the repository, so nothing will pick it up
 * - `manual`: a draft, or one on Adamant's own branches, which the worker leaves for a person
 * - `queued` / `resolving`: a request or a conflict heal is waiting to start, or merging the branches
 * - `review`: the agent opened a repair pull request into the source branch
 * - `resolved`: the repair passed and landed
 * - `failed`: the agent could not resolve it, or the request for one was refused
 */
export type ConflictStage =
  'waiting' | 'stopped' | 'manual' | 'queued' | 'resolving' | 'review' | 'resolved' | 'failed'

export interface ConflictRepairState {
  readonly stage: ConflictStage
  /** The conflict heal for this head commit, newest first; null before one exists. */
  readonly run: RunSummary | null
  /** A few words for the row's status. */
  readonly label: string
  /** One short line on what happens next. */
  readonly detail: string
  /** How far along the four steps it is: detected, resolving, repair PR, resolved. */
  readonly step: 0 | 1 | 2 | 3
}

const RESOLVING = new Set(['running', 'publishing'])
const REVIEW = new Set(['awaiting_hitl', 'changes_requested'])
const FAILED = new Set(['failed', 'aborted', 'report_only'])

function isAdamantBranch(branch: string): boolean {
  return branch.startsWith('adamant/')
}

/** What the repository's conflict requests and settings add, once they have loaded. */
export interface ConflictRequests {
  /** The repository's switch for the sync resolving conflicts itself; null while unknown. */
  readonly autoResolve: boolean | null
  /** The newest request for this pull request's head, from conflictRequestFor. */
  readonly request: Pick<ConflictResolution, 'status' | 'message'> | null
}

const NO_REQUESTS: ConflictRequests = { autoResolve: null, request: null }

/**
 * The newest request to resolve a pull request's conflicts at its current head. The list comes
 * newest first. A request the worker has not read yet has no head, so it counts for any.
 */
export function conflictRequestFor(
  pr: Pick<PullRequest, 'number' | 'headSha'>,
  requests: ReadonlyArray<ConflictResolution>,
): ConflictResolution | null {
  return (
    requests.find(
      (request) =>
        request.prNumber === pr.number &&
        (request.sourceSha === null || request.sourceSha === pr.headSha),
    ) ?? null
  )
}

/**
 * The conflict heal behind a pull request. The worker keys it on the pull request's head commit,
 * so a new push to the branch (a new head) starts over rather than showing the old attempt.
 */
export function conflictHealFor(
  pr: Pick<PullRequest, 'headSha'>,
  heals: ReadonlyArray<RunSummary>,
): RunSummary | null {
  let newest: RunSummary | null = null
  for (const run of heals) {
    if (run.kind !== 'conflict' || run.sourceSha !== pr.headSha) continue
    if (newest === null || run.createdAt > newest.createdAt) newest = run
  }
  return newest
}

/** What the conflicts section shows for one pull request, from the heals Adamant has run. */
export function conflictRepairOf(
  pr: Pick<PullRequest, 'headSha' | 'draft' | 'headBranch' | 'baseBranch'>,
  heals: ReadonlyArray<RunSummary>,
  healing: Pick<RepositoryHealStatus, 'automatic'> | undefined,
  { autoResolve, request }: ConflictRequests = NO_REQUESTS,
): ConflictRepairState {
  const run = conflictHealFor(pr, heals)
  if (run !== null) {
    if (run.status === 'queued') {
      return {
        stage: 'queued',
        run,
        step: 1,
        label: 'Queued',
        detail: 'An agent will start on it shortly',
      }
    }
    if (RESOLVING.has(run.status)) {
      return {
        stage: 'resolving',
        run,
        step: 1,
        label: 'Agent resolving',
        detail: 'Merging the branches and checking the result',
      }
    }
    if (REVIEW.has(run.status)) {
      return {
        stage: 'review',
        run,
        step: 2,
        label: run.status === 'changes_requested' ? 'Changes requested' : 'Repair ready',
        detail:
          run.status === 'changes_requested'
            ? 'Changes were requested on the repair pull request'
            : 'Review the repair pull request into the source branch',
      }
    }
    if (run.status === 'succeeded') {
      return {
        stage: 'resolved',
        run,
        step: 3,
        label: 'Resolved',
        detail: 'The repair landed on the branch',
      }
    }
    if (FAILED.has(run.status)) {
      return {
        stage: 'failed',
        run,
        step: 1,
        label: 'Not resolved',
        detail: 'The agent could not resolve these conflicts. Open the heal to see why',
      }
    }
  }
  // The worker skips these (server/worker/github.ts), so waiting on it would wait forever.
  if (pr.draft) {
    return {
      stage: 'manual',
      run: null,
      step: 0,
      label: 'Draft',
      detail: 'Drafts are left for a person to resolve',
    }
  }
  if (isAdamantBranch(pr.headBranch) || isAdamantBranch(pr.baseBranch)) {
    return {
      stage: 'manual',
      run: null,
      step: 0,
      label: 'Needs a person',
      detail: "Conflicts on Adamant's own branches are left for a person",
    }
  }
  // Until the worker reads GitHub, a request has no heal to show.
  if (request?.status === 'requested') {
    return {
      stage: 'queued',
      run: null,
      step: 1,
      label: 'Requested',
      detail: 'Checking the pull request before an agent starts',
    }
  }
  if (request?.status === 'refused') {
    return {
      stage: 'failed',
      run: null,
      step: 0,
      label: 'Refused',
      detail: request.message ?? 'The request to resolve it was refused',
    }
  }
  if (healing?.automatic === false) {
    return {
      stage: 'stopped',
      run: null,
      step: 0,
      label: 'Healing stopped',
      detail: 'Start healing to let an agent resolve it',
    }
  }
  return {
    stage: 'waiting',
    run: null,
    step: 0,
    label: 'Detected',
    detail:
      autoResolve === false
        ? 'Auto-resolve is off for this repository. Ask an agent to resolve it'
        : 'An agent picks it up on the next sync',
  }
}
