import { databaseUrl, directDatabaseUrl } from '../db/url.ts'
import { randomUUID } from 'node:crypto'
import {
  ConflictRepairSchema,
  HealModelSettingsSchema,
  VulnerabilityRepairSchema,
  CodeVulnerabilityRepairSchema,
} from '@adamant/contract'
import { constants as fsConstants } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { type BaseCheckpointSaver } from '@langchain/langgraph-checkpoint'
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres'
import { parseCronItem, parseCrontab, run } from 'graphile-worker'
import { LEFTOVER_MAX_AGE_MS, removeStaleDirs } from './leftovers.ts'
import { evictStaleCaches, warmSandboxImage } from './sandbox-provider.ts'
import {
  compileDeepHealGraph,
  type DeepRepairOptions,
  type HealRouteOptions,
} from '../agent/deep.ts'
import {
  isUnsupportedAccountModel,
  ProvidersLimitedError,
  ProvidersUnavailableError,
  type ProviderLimitStore,
} from '../agent/providers/limits.ts'
import {
  SandboxUnavailableError,
  sandboxResumeDelay,
  UntestedCandidateSchema,
  type UntestedCandidate,
} from '../agent/sandbox-unavailable.ts'
import { createPostgresLimitStore } from '../api/services/providerLimits.ts'
import { finalRunReason, publicRunReason, RunStoppedError } from '../agent/public-errors.ts'
import { GITHUB_SYNC_JOB, GITHUB_SYNC_TASK } from '../api/services/jobs.ts'
import {
  HEAL_ATTEMPT_CEILING,
  isRepeatedDiffNotice,
  resumeFailure,
} from '../agent/repeated-diff.ts'
import { type AgentState } from '../agent/state.ts'
import { createPostgresWebhookStore } from '../api/services/webhookStore.ts'
import { type RunRecorder } from '../agent/recorder.ts'
import { type GitProvider, type PullRequestRef, type SandboxProvider } from '../agent/deps.ts'
import { deleteExpiredOAuthStates } from '../api/services/authService.ts'
import { installationProblems, webhookProblems } from './doctor.ts'
import {
  createGitHubClient,
  privateKeyProblem,
  readGitHubAppConfig,
  type GitHubClient,
} from './github.ts'
import {
  conflictGitHubOf,
  conflictRequestStep,
  createPostgresConflictRequestStore,
} from './conflicts.ts'
import { createRunProviders } from './providers.ts'
import { normalizeCorrelationId } from '../shared/correlation.ts'
import { createPostgresCredentialStore, credentialEnv } from '../shared/provider-credentials.ts'
import {
  claimForMerge,
  createRunStore,
  createWorkerDb,
  failAbandonedRuns,
  FencedWorkerError,
  MissingWorkerLeaseError,
  reclaimExpiredLeases,
  recoverPublishingRun,
  revertClaim,
  settleHitlMerge,
  stuckPublishingRunIds,
  type FinishedStatus,
  type HealRun,
  type HitlMergeInput,
  type WorkerLeaseContext,
} from './runs.ts'
import { RunRepairMetadataError } from '../api/services/run-job-payload.ts'
import { startHeartbeat, type HeartbeatHandle } from './heartbeat.ts'
import { createPostgresSyncStore, syncGithub, type SyncGitHub, type SyncStore } from './sync.ts'
import {
  createGitHubCodeScan,
  createPostgresSecurityStore,
  securityScanStep,
  type SecurityStore,
} from '../security/scan.ts'
import {
  logFindingStatusError,
  runWorkerReproductionCheck,
  formatReproductionEvidence,
  type WorkerReproductionOptions,
  type WorkerReproductionResult,
} from '../security/worker-reproduction.ts'
import { type DockerSandbox } from '../sandbox/docker-sandbox.ts'
import { resolveFaultInjector, type FaultInjector } from '../shared/fault-injection.ts'

/**
 * `graph_step` loads the run and invokes `compileDeepHealGraph`. That helper
 * attaches this process's OpenAI key. Do not construct the client in the API.
 *
 * graphile-worker owns its own schema (`graphile_worker` by default) and its
 * own job-claiming (SELECT ... FOR UPDATE SKIP LOCKED). Nothing here
 * duplicates that — see server/db for why there is no hand-rolled jobs table.
 *
 * A thrown step is retried on the same thread (`thread_id = run_id`). The
 * retry starts the graph over from `initialState`; see that function for why
 * the dead worker's checkpoint must not leak into it.
 */
export type GraphStepHelpers = {
  logger: {
    info: (message: string, meta?: Record<string, unknown>) => void
    warn?: (message: string, meta?: Record<string, unknown>) => void
    error?: (message: string, meta?: Record<string, unknown>) => void
  }
  job?: { attempts: number; max_attempts: number }
  /** graphile-worker's; queues the heal again when every provider it may use is limited. */
  addJob?: (
    identifier: string,
    payload: unknown,
    spec: { runAt: Date; jobKey: string; maxAttempts: number },
  ) => Promise<unknown>
}

export type RunTools = {
  git: GitProvider
  sandbox: SandboxProvider
  recorder: RunRecorder
  /** The run's checkout, which a CLI provider repairs in a worktree of. */
  workspacePath?: string
  /** What a git command on that checkout must have set to read the run's own repository. */
  gitEnv?: () => Readonly<Record<string, string>>
  dispose?: () => Promise<void>
}

export function getWorkerId(env = process.env): string {
  return env.WORKER_ID ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`
}

export type GraphStepDependencies = {
  loadRun: (runId: string) => Promise<HealRun | null>
  markRunning: (runId: string, retry: boolean, workerId?: string) => Promise<boolean>
  markFinished: (
    runId: string,
    status: FinishedStatus,
    reason?: string,
    context?: WorkerLeaseContext,
  ) => Promise<void>
  /** US-08: Worker identifier for lease ownership. */
  workerId?: string
  /** US-08: Lease acquisition primitive. */
  acquireLease?: (
    runId: string,
    workerId: string,
    options?: { ttlMs?: number; now?: Date; retry?: boolean },
  ) => Promise<WorkerLeaseContext | null>
  /** E6-AUD-01: Active lease assertion primitive checked immediately before publishing mutations. */
  assertActiveLease?: (context: WorkerLeaseContext, now?: Date) => Promise<void>
  /** US-08: Lease release primitive. */
  releaseLease?: (
    context: WorkerLeaseContext,
    options?: {
      terminalStatus?: FinishedStatus
      nextStatus?: 'queued'
      reason?: string | undefined
      now?: Date
    },
  ) => Promise<boolean>
  /** US-08: Heartbeat starter hook. */
  startHeartbeat?: (lease: WorkerLeaseContext, abortController: AbortController) => HeartbeatHandle
  /** Called when an attempt throws and the queue will try again. Optional for tests. */
  recordAttemptFailure?: (runId: string, attempt: number, reason: string) => Promise<void>
  /** Absent in tests that do not care; the graph then merges. */
  autoMerge?: (runId: string) => Promise<boolean>
  /** The environment this run's repair uses: its owner's own Cursor key among it. */
  providerEnv?: (runId: string) => Promise<NodeJS.ProcessEnv>
  /** Whether the run was stopped from the app. Absent in tests that never stop one. */
  isStopped?: (runId: string) => Promise<boolean>
  /** Back to `queued` until the limit resets. Absent: a limited heal fails like any error. */
  deferRun?: (
    runId: string,
    deferral: { provider: string | null; resumeAt: Date; reason: string },
    context?: WorkerLeaseContext,
  ) => Promise<boolean>
  /** Provider limits shared by every heal; absent, each heal learns its own. */
  limits?: ProviderLimitStore
  /** Updates the run kind ('ci', 'cd', 'security', 'conflict') in the database. */
  setRunKind?: (
    runId: string,
    kind: 'ci' | 'cd' | 'security' | 'conflict',
    context?: WorkerLeaseContext,
  ) => Promise<void>
  /** Built per run: the worktree, refspec and recorder are all run-scoped. */
  createTools: (run: HealRun) => RunTools
  repairOptions?: DeepRepairOptions & Pick<HealRouteOptions, 'find'>
  checkpointer?: BaseCheckpointSaver
  /** Reproduction runner hook. Defaults to runWorkerReproductionCheck. */
  runReproductionCheck?: (options: WorkerReproductionOptions) => Promise<WorkerReproductionResult>
  /** Security finding store for lifecycle tracking. Defaults to PostgresSecurityStore in production. */
  securityStore?: SecurityStore
  /** Docker sandbox instance. */
  docker?: Pick<DockerSandbox, 'run' | 'unavailable' | 'removeRunContainers'>
  /** GitHub client for installation token generation. */
  github?: GitHubClient | null
  /** Host workspace root for reproduction check. */
  workspaceRoot?: string
  /** Host package cache root for reproduction check. */
  cacheRoot?: string | null
  /** Test-only deterministic fault injection hook (no-op in production). */
  faultInjector?: FaultInjector
}

const OAUTH_STATE_BATCH_SIZE = 1_000
const OAUTH_STATE_MAX_BATCHES = 50
/**
 * Heals in flight per process. A heal is mostly waiting (model calls, a
 * sandbox container with its own CPU and memory caps), so one at a time left a
 * single slow sandbox blocking every other red build.
 */
const DEFAULT_CONCURRENCY = 2

export function readConcurrency(env = process.env): number {
  const value = Number(env.ADAMANT_WORKER_CONCURRENCY ?? DEFAULT_CONCURRENCY)
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_CONCURRENCY
}

export function readWorkerDatabaseUrl(env = process.env): string | undefined {
  // Graphile Worker needs a session connection for LISTEN. A normal Postgres URL
  // can already be direct, even without a separate unpooled environment variable.
  return directDatabaseUrl(env) ?? databaseUrl(env)
}

/**
 * Where run worktrees live. When the worker itself runs in a container, the
 * sandbox is started by the host's Docker daemon, which resolves bind-mount
 * sources on the host, so this path must be the same path in the worker and
 * on the Docker host.
 */
export function readWorkspaceRoot(env = process.env): string {
  return env.ADAMANT_WORKSPACE_ROOT ?? path.join(os.tmpdir(), 'adamant-workspaces')
}

/**
 * Where package caches live, one directory per repository. Under the
 * workspace root by default, which the sandbox host already mounts. `none`
 * turns them off and every install is cold.
 */
export function readSandboxCacheRoot(workspaceRoot: string, env = process.env): string | null {
  const value = env.ADAMANT_SANDBOX_CACHE_ROOT
  if (value === 'none') return null
  return value || path.join(workspaceRoot, '.cache')
}

const DEFAULT_CACHE_MAX_AGE_DAYS = 14

/** How long a repository's install cache may sit unused before boot removes it. */
export function readSandboxCacheMaxAgeMs(env = process.env): number {
  const days = Number(env.ADAMANT_SANDBOX_CACHE_MAX_AGE_DAYS ?? DEFAULT_CACHE_MAX_AGE_DAYS)
  return (Number.isFinite(days) && days > 0 ? days : DEFAULT_CACHE_MAX_AGE_DAYS) * 24 * 60 * 60_000
}

export async function drainExpiredOAuthStates(deleteBatch: () => Promise<number>): Promise<number> {
  let deleted = 0

  for (let batch = 0; batch < OAUTH_STATE_MAX_BATCHES; batch += 1) {
    const count = await deleteBatch()
    deleted += count

    if (count < OAUTH_STATE_BATCH_SIZE) {
      break
    }
  }

  return deleted
}

export const SECURITY_MAX_ATTEMPTS = 2

/**
 * The graph's input, with every per-attempt field named rather than left to its
 * default. The checkpoint for `thread_id = run_id` outlives a worker that died,
 * and LangGraph folds a new input into that saved state; without these a
 * retried run began at the dead run's attempt count, holding its candidate and
 * verdict, and could give up before it had tried anything.
 */
export function initialState(
  run: HealRun,
  untested?: UntestedCandidate,
  extra?: { reproduction?: string | null },
): Partial<AgentState> {
  const previous = run.previous
  const dependencyRepair = Boolean(run.vulnerabilityRepair)
  const isSecurity =
    run.kind === 'security' || dependencyRepair || Boolean(run.codeVulnerabilityRepair)
  const candidateHashes = run.candidateHashes ? [...run.candidateHashes] : []

  return {
    reproduction: extra?.reproduction ?? null,
    // A resumed heal carries on from the attempt an earlier pass recorded. It gets two more
    // attempts only when that attempt was a new diff, and never more than HEAL_ATTEMPT_CEILING
    // in total. A diff already rejected and then resubmitted is not repaired again: another
    // pass copies it and the sandbox never runs. A security run keeps its own small budget.
    // A candidate the sandbox never ran stays on `untestedCandidate`.
    ...(previous
      ? {
          attemptNumber: previous.attemptNumber,
          maxAttempts: isSecurity
            ? SECURITY_MAX_ATTEMPTS
            : Math.min(
                HEAL_ATTEMPT_CEILING,
                previous.attemptNumber +
                  (previous.repeatedDiff === true || isRepeatedDiffNotice(previous.reason) ? 0 : 2),
              ),
          candidatePatch: previous.patch,
          lastAttemptFailure: resumeFailure(previous),
        }
      : {
          attemptNumber: 0,
          maxAttempts: isSecurity ? SECURITY_MAX_ATTEMPTS : 2,
          candidatePatch: null,
          lastAttemptFailure: null,
        }),
    // A pass deferred for the sandbox left a candidate it never tested. A pass that already
    // succeeded, then died before its pull request, is the same shape. Either is tested as the
    // attempt it was made in, so the wait spends no attempt and no repair.
    ...(untested ? { attemptNumber: untested.attemptNumber - 1 } : {}),
    untestedCandidate: untested ?? null,
    candidateHashes,
    runId: run.runId,
    repository: {
      owner: run.owner,
      name: run.name,
      installationId: run.installationId,
      defaultBranch: run.defaultBranch,
    },
    baseSha: run.baseSha,
    kind: isSecurity ? 'security' : (run.kind ?? 'ci'),
    dependencyRepair,
    deployEnvironment: null,
    status: 'queued',
    failure: null,
    sources: [],
    diagnostics: null,
    plan: null,
    candidateHash: null,
    sandboxResult: null,
    error: null,
    prNumber: null,
    prUrl: null,
  }
}

export { RunStoppedError }

/**
 * Checks the run is still wanted before each step that leaves the machine: a push, a PR, a
 * merge. A stop takes effect at the next of these, so a stopped heal never publishes, whatever
 * the model was doing when it was stopped.
 */
export function guardPublishing(
  git: GitProvider,
  stopped: () => Promise<boolean>,
  assertCanPublish?: () => Promise<void>,
): GitProvider {
  const wanted = async (): Promise<void> => {
    if (await stopped()) throw new RunStoppedError()
    if (assertCanPublish) await assertCanPublish()
  }
  const findPr = git.findPr
  return {
    ...git,
    ...(findPr
      ? {
          findPr: async (branch: string) => {
            await wanted()
            return findPr(branch)
          },
        }
      : {}),
    push: async (branch) => {
      await wanted()
      return git.push(branch)
    },
    openPr: async (branch, base, title, body) => {
      await wanted()
      return git.openPr(branch, base, title, body)
    },
    mergePr: async (prNumber, headSha) => {
      await wanted()
      return git.mergePr(prNumber, headSha)
    },
  }
}

export async function graphStep(
  payload: unknown,
  helpers: GraphStepHelpers,
  deps: GraphStepDependencies,
): Promise<void> {
  const runId = readRunId(payload)
  let run = await deps.loadRun(runId)
  if (!run) {
    throw new Error(`graph_step run not found: ${runId}`)
  }

  const workerId = deps.workerId ?? getWorkerId()
  let activeLease: WorkerLeaseContext | undefined

  if (deps.acquireLease && run.execution !== 'local') {
    const lease = await deps.acquireLease(runId, workerId, { retry: isRetry(helpers) })
    if (!lease) {
      helpers.logger.info('graph_step skipped because run lease could not be acquired', { runId })
      return
    }
    activeLease = lease
  } else {
    const claimed = await deps.markRunning(runId, isRetry(helpers), workerId)
    if (!claimed) {
      helpers.logger.info('graph_step skipped because run is not queued', { runId })
      return
    }
    if (run.execution !== 'local') {
      const reloaded = await deps.loadRun(runId)
      if (reloaded?.lease) {
        run = reloaded
        activeLease = reloaded.lease
      }
    }
  }

  const faults = resolveFaultInjector(deps.faultInjector)

  const payloadCorrelationId =
    typeof payload === 'object' && payload !== null && 'correlationId' in payload
      ? normalizeCorrelationId(payload.correlationId)
      : null
  const resolvedCorrelationId = payloadCorrelationId ?? normalizeCorrelationId(run.correlationId)

  if (activeLease || resolvedCorrelationId) {
    run = {
      ...run,
      ...(activeLease ? { lease: activeLease } : {}),
      ...(resolvedCorrelationId ? { correlationId: resolvedCorrelationId } : {}),
    }
  }

  helpers.logger.info('graph_step invoking heal graph', {
    runId,
    ...(resolvedCorrelationId ? { correlationId: resolvedCorrelationId } : {}),
  })

  // Built inside the try: the run is already `running`, so a factory that
  // throws on the last attempt must still mark it failed or it stays
  // `running` forever with no job left to reclaim it.
  let tools: RunTools | undefined
  const abortController = new AbortController()
  let heartbeat: HeartbeatHandle | undefined

  const onAbort = () => {
    if (deps.docker && runId) {
      deps.docker.removeRunContainers?.(runId).catch(() => {})
    }
  }
  abortController.signal.addEventListener('abort', onAbort, { once: true })

  if (activeLease && deps.startHeartbeat) {
    heartbeat = deps.startHeartbeat(activeLease, abortController)
  }

  try {
    await faults.check('worker.lease.acquired', { runId })
    const payloadCarriesRepair =
      typeof payload === 'object' &&
      payload !== null &&
      ('conflictRepair' in payload ||
        'vulnerabilityRepair' in payload ||
        'codeVulnerabilityRepair' in payload)
    // The DB copy is only a fallback; the kind checks below still fail closed without either.
    if (run.repairMetadataError && !payloadCarriesRepair) {
      throw new RunRepairMetadataError(run.repairMetadataError)
    }

    const rawConflictRepair =
      typeof payload === 'object' && payload !== null && 'conflictRepair' in payload
        ? payload.conflictRepair
        : run.conflictRepair
    const conflictRepair =
      rawConflictRepair !== undefined ? ConflictRepairSchema.parse(rawConflictRepair) : undefined
    if (conflictRepair && conflictRepair.sourceSha !== run.baseSha)
      throw new Error('Conflict repair source does not match the queued run')

    const rawVulnerabilityRepair =
      typeof payload === 'object' && payload !== null && 'vulnerabilityRepair' in payload
        ? payload.vulnerabilityRepair
        : run.vulnerabilityRepair
    const vulnerabilityRepair =
      rawVulnerabilityRepair !== undefined
        ? VulnerabilityRepairSchema.parse(rawVulnerabilityRepair)
        : undefined
    if (vulnerabilityRepair && vulnerabilityRepair.targetSha !== run.baseSha)
      throw new Error('Vulnerability repair target does not match the queued run')

    const rawCodeVulnerabilityRepair =
      typeof payload === 'object' && payload !== null && 'codeVulnerabilityRepair' in payload
        ? payload.codeVulnerabilityRepair
        : run.codeVulnerabilityRepair
    const codeVulnerabilityRepair =
      rawCodeVulnerabilityRepair !== undefined
        ? CodeVulnerabilityRepairSchema.parse(rawCodeVulnerabilityRepair)
        : undefined
    if (codeVulnerabilityRepair && codeVulnerabilityRepair.targetSha !== run.baseSha)
      throw new Error('Code vulnerability repair targetSha does not match the queued run baseSha')
    if (vulnerabilityRepair && codeVulnerabilityRepair)
      throw new Error(
        'Ambiguous payload: vulnerabilityRepair and codeVulnerabilityRepair are mutually exclusive',
      )
    if (run.kind === 'conflict' && !conflictRepair) {
      throw new RunRepairMetadataError(
        `Conflict run ${runId} cannot execute without conflictRepair metadata`,
        'missing_conflict_repair',
      )
    }
    if (run.kind === 'security' && !vulnerabilityRepair && !codeVulnerabilityRepair) {
      throw new RunRepairMetadataError(
        `Security run ${runId} cannot execute without vulnerability repair metadata`,
        'missing_security_repair',
      )
    }

    let preHealReproductionSummary: string | null = null

    // Reproduction gate for code vulnerability repair:
    if (codeVulnerabilityRepair) {
      const reproFn = deps.runReproductionCheck ?? runWorkerReproductionCheck
      let reproResult: WorkerReproductionResult
      try {
        reproResult = await reproFn({
          runId,
          finding: {
            findingId: codeVulnerabilityRepair.findingId,
            advisoryId: codeVulnerabilityRepair.advisoryId,
            affectedFile: codeVulnerabilityRepair.affectedFile,
            targetSha: codeVulnerabilityRepair.targetSha,
            targetBranch: codeVulnerabilityRepair.targetBranch,
            ...(codeVulnerabilityRepair.cweId ? { cweId: codeVulnerabilityRepair.cweId } : {}),
            ...(typeof codeVulnerabilityRepair.affectedLine === 'number'
              ? { affectedLine: codeVulnerabilityRepair.affectedLine }
              : {}),
          },
          repository: {
            owner: run.owner,
            name: run.name,
            token: async () =>
              deps.github ? deps.github.installationToken(run.installationId) : '',
          },
          ...(deps.workspaceRoot ? { workspaceRoot: deps.workspaceRoot } : {}),
          ...(deps.cacheRoot ? { cacheDir: path.join(deps.cacheRoot, run.repositoryId) } : {}),
          ...(deps.securityStore ? { securityStore: deps.securityStore } : {}),
          ...(deps.docker ? { docker: deps.docker } : {}),
          ...(helpers.logger ? { logger: helpers.logger } : {}),
        })
      } catch (reproErr: unknown) {
        if (deps.securityStore) {
          await deps.securityStore
            .markFindingStatus(codeVulnerabilityRepair.findingId, 'open')
            .catch((statusErr: unknown) => {
              logFindingStatusError(helpers.logger, {
                runId,
                findingId: codeVulnerabilityRepair.findingId,
                targetStatus: 'open',
                error: statusErr,
              })
            })
        }
        const msg = reproErr instanceof Error ? reproErr.message : String(reproErr)
        reproResult = {
          status: 'execution_error',
          reproduced: false,
          reason: `Reproduction check failed with exception: ${msg}`,
          error: msg,
        }
      }

      if (reproResult && reproResult.status === 'reproduced' && reproResult.reproduced) {
        preHealReproductionSummary = formatReproductionEvidence(reproResult)
        if (deps.securityStore) {
          await deps.securityStore.markFindingStatus(
            codeVulnerabilityRepair.findingId,
            'reproduced',
          )
        }
        helpers.logger.info('graph_step vulnerability reproduced; proceeding to heal graph', {
          runId,
          findingId: codeVulnerabilityRepair.findingId,
        })
      } else if (reproResult && reproResult.status === 'not_reproduced') {
        if (deps.securityStore) {
          await deps.securityStore
            .markFindingStatus(codeVulnerabilityRepair.findingId, 'open')
            .catch((statusErr: unknown) => {
              logFindingStatusError(helpers.logger, {
                runId,
                findingId: codeVulnerabilityRepair.findingId,
                targetStatus: 'open',
                error: statusErr,
              })
            })
        }
        helpers.logger.info('graph_step vulnerability reproduction failed: not reproduced', {
          runId,
          reason: reproResult.reason,
        })
        await deps.markFinished(
          runId,
          'failed',
          reproResult.reason || 'The vulnerability could not be reproduced on unchanged code.',
          activeLease,
        )
        return
      } else if (reproResult && reproResult.status === 'inconclusive') {
        if (deps.securityStore) {
          await deps.securityStore
            .markFindingStatus(codeVulnerabilityRepair.findingId, 'open')
            .catch((statusErr: unknown) => {
              logFindingStatusError(helpers.logger, {
                runId,
                findingId: codeVulnerabilityRepair.findingId,
                targetStatus: 'open',
                error: statusErr,
              })
            })
        }
        helpers.logger.info('graph_step vulnerability reproduction inconclusive', {
          runId,
          reason: reproResult.reason,
        })
        await deps.markFinished(
          runId,
          'failed',
          reproResult.reason || 'The vulnerability reproduction check was inconclusive.',
          activeLease,
        )
        return
      } else if (reproResult && reproResult.status === 'execution_error') {
        if (deps.securityStore) {
          await deps.securityStore
            .markFindingStatus(codeVulnerabilityRepair.findingId, 'open')
            .catch((statusErr: unknown) => {
              logFindingStatusError(helpers.logger, {
                runId,
                findingId: codeVulnerabilityRepair.findingId,
                targetStatus: 'open',
                error: statusErr,
              })
            })
        }
        const reason =
          reproResult.reason || reproResult.error || 'Reproduction infrastructure error'
        helpers.logger.info('graph_step vulnerability reproduction infrastructure error', {
          runId,
          reason,
        })
        const resumeAt = new Date(Date.now() + sandboxResumeDelay(reason))
        throw new SandboxUnavailableError(reason, resumeAt)
      } else {
        // Unknown or malformed result: fail closed
        if (deps.securityStore) {
          await deps.securityStore
            .markFindingStatus(codeVulnerabilityRepair.findingId, 'open')
            .catch((statusErr: unknown) => {
              logFindingStatusError(helpers.logger, {
                runId,
                findingId: codeVulnerabilityRepair.findingId,
                targetStatus: 'open',
                error: statusErr,
              })
            })
        }
        helpers.logger.info('graph_step vulnerability reproduction returned unexpected result', {
          runId,
          reproResult,
        })
        await deps.markFinished(
          runId,
          'failed',
          'Vulnerability reproduction check returned an unexpected or malformed result.',
          activeLease,
        )
        return
      }
    }
    const executionRun = conflictRepair
      ? {
          ...run,
          defaultBranch: conflictRepair.sourceBranch,
          conflictRepair,
          ...(activeLease ? { lease: activeLease } : {}),
        }
      : vulnerabilityRepair
        ? {
            ...run,
            defaultBranch: vulnerabilityRepair.targetBranch,
            kind: 'security' as const,
            vulnerabilityRepair,
            ...(activeLease ? { lease: activeLease } : {}),
          }
        : codeVulnerabilityRepair
          ? {
              ...run,
              defaultBranch: codeVulnerabilityRepair.targetBranch,
              kind: 'security' as const,
              codeVulnerabilityRepair,
              ...(activeLease ? { lease: activeLease } : {}),
            }
          : { ...run, ...(activeLease ? { lease: activeLease } : {}) }
    tools = deps.createTools(executionRun)
    // A run that already opened its pull request is past repairing: its publication cannot
    // change. Started over (its worker died after the PR, or the sync resumed it while the
    // check was still red), it wrote a new candidate the recorder had to reject, failed, was
    // resumed, and repaired again, paying for a model call each round. It waits on the pull
    // request it opened instead.
    const publishedPr = await tools.recorder.publishedPrNumber()
    if (publishedPr !== null) {
      await tools.recorder.audit('run.awaiting_review', {
        prNumber: publishedPr,
        reason: 'recovered_after_publication',
      })
      await deps.markFinished(runId, 'awaiting_hitl', undefined, activeLease)
      helpers.logger.info('graph_step: run already opened its pull request; awaiting review', {
        runId,
        prNumber: publishedPr,
      })
      return
    }
    // An open pull request on this run's branch was opened by an earlier pass that died before
    // the publication row was written. Repairing again would push a new commit onto the branch
    // that pull request already shows. A conflict repair is the exception: it is meant to push
    // onto the pull request it repairs. The lookup runs only when an earlier attempt exists, so
    // a first heal does not pay for it.
    const openPr = await openPullRequestForRetry(runId, executionRun, tools.git, helpers.logger)
    if (openPr) {
      await tools.recorder.audit('run.awaiting_review', {
        prNumber: openPr.number,
        prUrl: openPr.url,
        reason: 'recovered_existing_pr',
      })
      await deps.markFinished(runId, 'awaiting_hitl', undefined, activeLease)
      helpers.logger.info('graph_step: run already has an open pull request; awaiting review', {
        runId,
        prNumber: openPr.number,
      })
      return
    }
    const checkpointer = deps.checkpointer
    const autoMerge = deps.autoMerge
    const isStopped = deps.isStopped
    const setRunKind = deps.setRunKind
    const assertLease = deps.assertActiveLease
    const assertCanPublish =
      assertLease && run.execution !== 'local'
        ? activeLease
          ? () => assertLease(activeLease)
          : async () => {
              throw new MissingWorkerLeaseError(runId)
            }
        : undefined
    const runTools = {
      git:
        isStopped || assertCanPublish || faults.enabled
          ? guardPublishing(
              tools.git,
              async () => {
                await faults.check('cancel.checkpoint', { runId })
                return isStopped ? isStopped(runId) : false
              },
              assertCanPublish,
            )
          : tools.git,
      sandbox: tools.sandbox,
      recorder: tools.recorder,
      ...(faults.enabled ? { faultInjector: faults } : {}),
      ...(autoMerge ? { autoMerge: () => autoMerge(runId) } : {}),
      ...(setRunKind
        ? {
            setRunKind: (kind: 'ci' | 'cd' | 'security' | 'conflict') =>
              setRunKind(runId, kind, activeLease),
          }
        : {}),
    }
    const rawModelSettings =
      typeof payload === 'object' &&
      payload !== null &&
      'modelSettings' in payload &&
      payload.modelSettings !== undefined
        ? payload.modelSettings
        : run.modelSettings
    const chosen = HealModelSettingsSchema.parse(rawModelSettings ?? {})
    const providerEnv = deps.providerEnv ? await deps.providerEnv(runId) : undefined
    const graph = compileDeepHealGraph(
      { runId, ...runTools },
      {
        ...deps.repairOptions,
        ...(providerEnv ? { env: providerEnv } : {}),
        settings: chosen,
        ...(deps.limits ? { limits: deps.limits } : {}),
        ...(tools.workspacePath ? { workspacePath: tools.workspacePath } : {}),
        ...(tools.gitEnv ? { gitEnv: tools.gitEnv } : {}),
        ...(checkpointer ? { checkpointer } : {}),
        kind: executionRun.kind,
        dependencyRepair: Boolean(vulnerabilityRepair),
      },
    )
    const finalState = await graph.invoke(
      initialState(executionRun, carriedCandidate(executionRun, payload), {
        ...(preHealReproductionSummary ? { reproduction: preHealReproductionSummary } : {}),
      }),
      {
        configurable: { thread_id: runId },
        signal: abortController.signal,
      },
    )
    const status: FinishedStatus =
      finalState.status === 'completed'
        ? 'succeeded'
        : finalState.status === 'awaiting_hitl'
          ? 'awaiting_hitl'
          : 'failed'
    await deps.markFinished(runId, status, finalState.error ?? undefined, activeLease)
  } catch (error) {
    // Stopped from the app: the run is already aborted and must not be retried or failed.
    if (error instanceof RunStoppedError) {
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'codeVulnerabilityRepair' in payload &&
        deps.securityStore
      ) {
        const parsed = CodeVulnerabilityRepairSchema.safeParse(payload.codeVulnerabilityRepair)
        if (parsed.success) {
          await deps.securityStore
            .markFindingStatus(parsed.data.findingId, 'open')
            .catch((statusErr: unknown) => {
              logFindingStatusError(helpers.logger, {
                runId,
                findingId: parsed.data.findingId,
                targetStatus: 'open',
                error: statusErr,
              })
            })
        }
      }
      helpers.logger.info('graph_step stopped by the user', { runId })
      return
    }
    if (
      error instanceof FencedWorkerError ||
      abortController.signal.reason instanceof FencedWorkerError
    ) {
      helpers.logger.warn?.(
        'graph_step worker was fenced or lease expired; aborting without updating run status',
        {
          runId,
          error:
            error instanceof FencedWorkerError
              ? error.message
              : (abortController.signal.reason as FencedWorkerError).message,
        },
      )
      return
    }
    if (error instanceof ProvidersUnavailableError) {
      await deps.markFinished(
        runId,
        'failed',
        'No configured model provider could run on the healing worker. Configure a provider on the worker, then retry the heal.',
        activeLease,
      )
      return
    }
    // A ChatGPT Codex account that rejected the model rejects it on every pickup. Failing the
    // run here stops the queue from gathering sources and calling the same model again.
    if (isUnsupportedAccountModel(error)) {
      helpers.logger.info('graph_step stopped on a model the account cannot use', { runId })
      await deps.markFinished(runId, 'failed', publicRunReason(error), activeLease)
      return
    }
    if (error instanceof ProvidersLimitedError || error instanceof SandboxUnavailableError) {
      if (await deferHeal(runId, payload, error, helpers, deps, activeLease)) return
      // Done waiting, or nowhere to wait. A queue retry would meet the same limit or the same
      // missing sandbox a minute later, after paying for another repair, so the run ends here.
      helpers.logger.info('graph_step stopped waiting and failed the run', { runId })
      await deps.markFinished(runId, 'failed', finalRunReason(error), activeLease)
      return
    }
    // The timeline shows this; the queue logs the error itself when it is rethrown below.
    const reason = publicRunReason(error)
    if (isLastAttempt(helpers)) {
      await deps.markFinished(runId, 'failed', reason, activeLease)
    } else {
      let releaseLost = false
      if (activeLease && deps.releaseLease) {
        try {
          const released = await deps.releaseLease(activeLease, { nextStatus: 'queued' })
          if (!released) {
            releaseLost = true
          }
        } catch (releaseError: unknown) {
          helpers.logger.warn?.(
            'graph_step failed to release lease before transient retry; keeping error path fenced',
            {
              runId,
              error: releaseError instanceof Error ? releaseError.message : String(releaseError),
            },
          )
        }
      }
      if (releaseLost) {
        helpers.logger.warn?.(
          'graph_step lost active lease before transient retry; aborting without rethrowing',
          { runId },
        )
        return
      }
      // The queue retries after a backoff; until then the feed showed a run
      // that started and went quiet, with nothing to say why.
      await deps.recordAttemptFailure?.(runId, helpers.job?.attempts ?? 1, reason)
    }
    throw error
  } finally {
    if (heartbeat) {
      await heartbeat.stop().catch(() => {})
    }
    abortController.signal.removeEventListener('abort', onAbort)
    // The worktree holds a checkout of someone's repository. It goes away
    // whether the run merged, gave up, or threw.
    await tools?.dispose?.().catch(() => {})
    // The checkpoints hold source excerpts and candidate patches. Nothing resumes from them: a
    // retry starts the graph from its initial state, so they are dropped with the attempt.
    await deps.checkpointer?.deleteThread(runId).catch(() => {})
  }
}

/** A heal queued again for a limit this many times has waited long enough; it fails instead. */
export const MAX_HEAL_DEFERRALS = 6

function deferralsOf(payload: unknown): number {
  const value =
    typeof payload === 'object' && payload !== null && 'deferrals' in payload
      ? payload.deferrals
      : 0
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0
}

/**
 * An earlier pass of this run already opened `adamant/{runId}` and then died before recording
 * the publication. Null when there is nothing to recover, the lookup fails, or this is a
 * conflict repair (those push onto the pull request they repair).
 */
async function openPullRequestForRetry(
  runId: string,
  run: HealRun,
  git: GitProvider,
  logger: GraphStepHelpers['logger'],
): Promise<PullRequestRef | null> {
  if (!run.previous || run.kind === 'conflict') return null
  const findPr = git.findPr
  if (!findPr) return null
  try {
    const existing = await findPr(`adamant/${runId}`)
    return existing?.state === 'open' ? existing : null
  } catch {
    // A failed lookup must not fail the heal, and the error can carry repository text.
    logger.info('graph_step could not look up an existing pull request; continuing the heal', {
      runId,
    })
    return null
  }
}

/**
 * The candidate this attempt should test without calling a model. A payload candidate was never
 * tested and wins. Otherwise a patch the sandbox already passed is tested again, so a worker
 * that died before the pull request does not pay for a new repair or push a different diff.
 */
function carriedCandidate(run: HealRun, payload: unknown): UntestedCandidate | undefined {
  return untestedOf(payload) ?? passedCandidate(run)
}

function passedCandidate(run: HealRun): UntestedCandidate | undefined {
  const previous = run.previous
  if (!previous || previous.outcome !== 'success') return undefined
  const patch = previous.patch
  if (patch === null || patch.trim().length === 0) return undefined
  if (!Number.isInteger(previous.attemptNumber) || previous.attemptNumber < 1) return undefined
  return {
    attemptNumber: previous.attemptNumber,
    patch,
    diagnosis: null,
    plan: null,
  }
}

/** The candidate a deferred pass could not test, if the job carries a well-formed one. */
function untestedOf(payload: unknown): UntestedCandidate | undefined {
  if (typeof payload === 'object' && payload !== null) {
    if ('untested' in payload) {
      const parsed = UntestedCandidateSchema.safeParse((payload as { untested: unknown }).untested)
      if (parsed.success) return parsed.data
    }
    if ('upgradeDiff' in payload) {
      const diff = (payload as { upgradeDiff?: unknown }).upgradeDiff
      if (typeof diff === 'string' && diff.trim().length > 0) {
        return {
          attemptNumber: 1,
          patch: diff,
          diagnosis: 'Automated package upgrade to fix vulnerability',
          plan: 'Upgrade dependency to fixed version',
        }
      }
    }
  }
  return undefined
}

/**
 * Queues the heal again for when its providers' limits reset, as a fresh job so the wait spends
 * none of its attempts. False when it cannot wait (no queue to wait in, waited too often), and
 * the caller fails it with the limit as the reason.
 */
async function deferHeal(
  runId: string,
  payload: unknown,
  error: ProvidersLimitedError | SandboxUnavailableError,
  helpers: GraphStepHelpers,
  deps: GraphStepDependencies,
  activeLease?: WorkerLeaseContext,
): Promise<boolean> {
  const deferrals = deferralsOf(payload)
  if (!helpers.addJob || !deps.deferRun || deferrals >= MAX_HEAL_DEFERRALS) return false
  // The run goes back to queued first: a job that ran before that would find it running.
  let queued: boolean
  try {
    queued = await deps.deferRun(
      runId,
      {
        provider: error instanceof ProvidersLimitedError ? error.provider : null,
        resumeAt: error.resumeAt,
        reason: error.message,
      },
      activeLease,
    )
  } catch (deferError: unknown) {
    if (deferError instanceof FencedWorkerError) {
      helpers.logger.warn?.(
        'graph_step worker was fenced during deferral; aborting without rescheduling',
        {
          runId,
          error: deferError.message,
        },
      )
      return true
    }
    throw deferError
  }
  if (!queued) {
    helpers.logger.info('graph_step limited run was stopped meanwhile', { runId })
    return true
  }
  // A candidate made before the sandbox failed is kept; a check before any repair keeps the one
  // an earlier deferral carried, if any.
  const candidate = error instanceof SandboxUnavailableError ? error.candidate : undefined
  const next = {
    ...(payload as Record<string, unknown>),
    deferrals: deferrals + 1,
    ...(candidate ? { untested: candidate } : {}),
  }
  await helpers.addJob('graph_step', next, {
    runAt: error.resumeAt,
    jobKey: runId,
    maxAttempts: 3,
  })
  helpers.logger.info('graph_step waiting for a provider limit to reset', {
    runId,
    ...(error instanceof ProvidersLimitedError ? { provider: error.provider } : {}),
    resumeAt: error.resumeAt.toISOString(),
  })
  return true
}

/**
 * One pass of the GitHub sync. Without the App configured there is nothing to read;
 * that is said once at boot, so the task returns quietly instead of failing every
 * minute.
 */
export async function syncStep(
  helpers: GraphStepHelpers,
  deps: { github: SyncGitHub | null; store: SyncStore },
): Promise<void> {
  if (!deps.github) return
  const report = await syncGithub(deps.github, deps.store)
  helpers.logger.info('GitHub sync', {
    installations: report.installations,
    repositories: report.repositories,
    queued: report.queued,
    reviewed: report.reviewed,
  })
  for (const error of report.errors) helpers.logger.info(`GitHub sync: ${error}`)
}

const SWEEP_JOB = {
  jobKey: 'sweep_hitl_publishing',
  jobKeyMode: 'preserve_run_at',
  maxAttempts: 1,
} as const

export type HitlMergeHelpers = {
  logger: { info: (msg: string, meta?: Record<string, unknown>) => void }
}

export type HitlMergeDependencies = {
  claimForMerge: (runId: string) => Promise<HitlMergeInput | null>
  settleHitlMerge: (runId: string) => Promise<void>
  revertClaim: (runId: string) => Promise<void>
  /**
   * Crash-recovery: called when claimForMerge returns null to check whether
   * the run is already in `publishing` from a previous attempt that died.
   * Optional so existing tests that do not cover this path are not affected.
   */
  recoverPublishingRun?: (runId: string) => Promise<HitlMergeInput | null>
  mergePr: (input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
    headRef: string
    headSha: string
    runId: string
  }) => Promise<void>
  pullRequestState: (input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
  }) => Promise<{
    state: string
    merged: boolean
    headRef: string
    headSha: string
    headRepoFullName: string | null
  }>
  /** Test-only deterministic fault injection hook (no-op in production). */
  faultInjector?: FaultInjector
}

/**
 * Merges the PR for a run that a human approved via POST /runs/:id/hitl.
 * Uses a two-phase claim (awaiting_hitl → publishing) so the API can answer
 * 409 if a decision arrives while the merge is in flight.
 *
 * Crash recovery: if the worker died after the GitHub merge but before
 * settleHitlMerge, the retry detects `prState.merged === true` and settles.
 */
export async function hitlMergeStep(
  payload: unknown,
  helpers: HitlMergeHelpers,
  deps: HitlMergeDependencies,
): Promise<void> {
  const runId = readRunId(payload)

  // Phase 1: atomic claim (awaiting_hitl → publishing) + all pre-flight checks.
  let input = await deps.claimForMerge(runId)
  if (!input) {
    // Crash-recovery path: a previous worker invocation may have died after the
    // GitHub merge but before settleHitlMerge. In that case the run is still in
    // `publishing` with a valid approval. Try to reload the merge input without
    // repeating the CAS transition.
    input = deps.recoverPublishingRun ? await deps.recoverPublishingRun(runId) : null
    if (!input) {
      // The run moved on (aborted, already succeeded) or approval was invalidated.
      helpers.logger.info('hitl_merge skipped: no eligible run or approval', { runId })
      return
    }
    helpers.logger.info('hitl_merge: recovered publishing run, checking PR state', { runId })
  }

  // Phase 2: check the PR state before calling merge. This is the crash recovery
  // path: if the worker died after the GitHub merge we see merged === true here
  // and settle without a redundant API call.
  const prState = await deps.pullRequestState({
    installationId: input.installationId,
    owner: input.owner,
    name: input.name,
    prNumber: input.prNumber,
  })

  if (prState.merged) {
    // Validate PR identity before settling. The recovery path reaches here when
    // the worker died after a successful GitHub merge but before database settlement.
    // `merged: true` alone is not sufficient — verify the actual head matches what
    // was approved, so a PR on the wrong repository or branch cannot trigger settlement.
    if (!pullRequestMergedAsApproved(prState, input)) {
      // Fail closed: revert so the run does not silently succeed on wrong PR data.
      await deps.revertClaim(runId)
      const expectedRepoFullName = `${input.owner}/${input.name}`.toLowerCase()
      throw new Error(
        `hitl_merge: merged PR #${input.prNumber} identity mismatch — ` +
          `expected ${expectedRepoFullName}:${input.headRef}@${input.headSha}, ` +
          `got ${prState.headRepoFullName ?? '(deleted)'}:${prState.headRef}@${prState.headSha}`,
      )
    }
    helpers.logger.info('hitl_merge: PR already merged, settling', { runId })
    await deps.settleHitlMerge(runId)
    return
  }

  if (prState.state !== 'open') {
    // PR was closed without merging (e.g. manually closed). Revert so the run
    // returns to awaiting_hitl and a human can decide what to do next.
    await deps.revertClaim(runId)
    throw new Error(`hitl_merge: PR #${input.prNumber} is ${prState.state}, not open`)
  }

  // Phase 3: merge. The headSha pins the merge to the commit that passed the sandbox.
  const faults = resolveFaultInjector(deps.faultInjector)
  try {
    await faults.check('github.pr.merge', { runId })
    await deps.mergePr({
      installationId: input.installationId,
      owner: input.owner,
      name: input.name,
      prNumber: input.prNumber,
      headRef: input.headRef,
      headSha: input.headSha,
      runId,
    })
  } catch (error) {
    // A timeout can land after GitHub has already merged. Read the PR again
    // instead of matching the error text: our own refusal says "it is merged",
    // and so can an unrelated message.
    const again = await deps.pullRequestState({
      installationId: input.installationId,
      owner: input.owner,
      name: input.name,
      prNumber: input.prNumber,
    })
    if (pullRequestMergedAsApproved(again, input)) {
      helpers.logger.info('hitl_merge: merge failed but the approved PR is merged, settling', {
        runId,
      })
      await deps.settleHitlMerge(runId)
      return
    }
    // Any other GitHub error is transient: revert so graphile-worker can retry.
    await deps.revertClaim(runId)
    throw error
  }

  // Phase 4: settle.
  await faults.check('db.transaction', { runId, operation: 'settleHitlMerge' })
  await deps.settleHitlMerge(runId)
  helpers.logger.info('hitl_merge: merged and settled', { runId })
}

type PullRequestSnapshot = {
  state: string
  merged: boolean
  headRef: string
  headSha: string
  headRepoFullName: string | null
}

/** True when GitHub reports this PR merged at the commit the approval named. */
function pullRequestMergedAsApproved(prState: PullRequestSnapshot, input: HitlMergeInput): boolean {
  if (!prState.merged) return false
  return (
    prState.headRepoFullName === `${input.owner}/${input.name}`.toLowerCase() &&
    prState.headRef === input.headRef &&
    prState.headSha.toLowerCase() === input.headSha.toLowerCase()
  )
}

/**
 * Releases runs left in `publishing` after the worker died. A merged PR that
 * still matches its approval is settled. Anything else goes back to
 * `awaiting_hitl`, so a later decision is not answered 409 forever.
 * A GitHub read that fails leaves the run alone for the next pass.
 */
export async function sweepPublishingRuns(
  runIds: readonly string[],
  deps: Pick<
    HitlMergeDependencies,
    'recoverPublishingRun' | 'revertClaim' | 'settleHitlMerge' | 'pullRequestState'
  > &
    HitlMergeHelpers,
): Promise<void> {
  for (const runId of runIds) {
    const input = deps.recoverPublishingRun ? await deps.recoverPublishingRun(runId) : null
    if (!input) {
      await deps.revertClaim(runId)
      deps.logger.info('hitl sweep: reverted a publishing run with nothing left to merge', {
        runId,
      })
      continue
    }
    let prState: PullRequestSnapshot
    try {
      prState = await deps.pullRequestState({
        installationId: input.installationId,
        owner: input.owner,
        name: input.name,
        prNumber: input.prNumber,
      })
    } catch (error) {
      deps.logger.info('hitl sweep: left a publishing run; GitHub could not be read', {
        runId,
        error: error instanceof Error ? error.message : 'unknown',
      })
      continue
    }
    if (pullRequestMergedAsApproved(prState, input)) {
      await deps.settleHitlMerge(runId)
      deps.logger.info('hitl sweep: settled a publishing run whose PR is merged', { runId })
      continue
    }
    await deps.revertClaim(runId)
    deps.logger.info('hitl sweep: returned a publishing run to awaiting review', { runId })
  }
}

function readRunId(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('graph_step payload must be an object with runId')
  }
  const runId = (payload as { runId?: unknown }).runId
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new Error('graph_step payload must be an object with runId')
  }
  return runId
}

function isLastAttempt(helpers: GraphStepHelpers): boolean {
  const job = helpers.job
  if (!job) return true
  return job.attempts >= job.max_attempts
}

function isRetry(helpers: GraphStepHelpers): boolean {
  return (helpers.job?.attempts ?? 1) > 1
}

async function main() {
  const connectionString = readWorkerDatabaseUrl()

  if (!connectionString) {
    throw new Error('NEON_DATABASE_URL is required to start @adamant/worker')
  }

  // Started first and not awaited: on a cold host the image pull is the
  // longest step of boot and nothing below needs it. Without it the first
  // heal spent its first minute on the registry, inside its install timeout.
  void warmSandboxImage()

  const concurrency = readConcurrency()
  const workspaceRoot = readWorkspaceRoot()
  const cacheRoot = readSandboxCacheRoot(workspaceRoot)
  if (cacheRoot) {
    // Not awaited: removing an idle cache can take a while and no heal needs it.
    evictStaleCaches(cacheRoot, readSandboxCacheMaxAgeMs())
      .then((removed) => {
        if (removed.length > 0)
          console.log(`@adamant/worker removed ${removed.length} idle cache(s)`)
      })
      .catch(() => {})
  }
  // Checkouts and scratch folders a crashed worker left behind. Not awaited, like the caches.
  for (const [root, options] of [
    [workspaceRoot, { skip: ['.cache'] }],
    [os.tmpdir(), { prefix: 'adamant-cli-' }],
    [os.tmpdir(), { prefix: 'adamant-askpass-' }],
  ] as const) {
    removeStaleDirs(root, { maxAgeMs: LEFTOVER_MAX_AGE_MS, ...options })
      .then((removed) => {
        if (removed.length > 0)
          console.log(`@adamant/worker removed ${removed.length} abandoned folder(s)`)
      })
      .catch(() => {})
  }
  // Fail at boot, not on the first heal, when the worktree root is unusable.
  await fs.mkdir(workspaceRoot, { recursive: true })
  await fs.access(workspaceRoot, fsConstants.W_OK)
  // Said at boot as well as on each run: the run's reason is only seen once a heal fails.
  const app = readGitHubAppConfig()
  const appProblem = app
    ? privateKeyProblem(app.privateKey)
    : 'GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are not set.'
  if (appProblem) console.error(`@adamant/worker: heals will fail. ${appProblem}`)
  const github = app && !appProblem ? createGitHubClient(app) : null
  if (github) {
    // Not awaited: GitHub being slow must not hold the worker's start.
    Promise.all([github.appWebhook(), github.listInstallations()])
      .then(([webhook, installations]) => {
        for (const problem of [
          ...webhookProblems(webhook),
          ...installationProblems(installations),
        ]) {
          console.error(`@adamant/worker: ${problem}`)
        }
      })
      .catch(() => {})
  }

  // graphile-worker holds one connection for LISTEN and one per job in flight;
  // each heal also uses the pool for its recorder and checkpoints.
  const db = createWorkerDb(connectionString, concurrency * 2 + 4)
  const store = createRunStore(db)
  const providerEnvFor = credentialEnv(createPostgresCredentialStore(db))
  const checkpointer = new PostgresSaver(db.$client)
  await checkpointer.setup()

  const deps: GraphStepDependencies = {
    ...store,
    workerId: getWorkerId(),
    startHeartbeat: (lease, abortController) => startHeartbeat(db, lease, abortController),
    // The one client, so runs share its installation tokens with the sync.
    createTools: (healRun) =>
      createRunProviders({
        db,
        run: healRun,
        workspaceRoot,
        cacheRoot,
        ...(github ? { github } : {}),
      }),
    checkpointer,
    limits: createPostgresLimitStore(db),
    providerEnv: async (runId) => providerEnvFor(await store.runOwner(runId)),
    securityStore: createPostgresSecurityStore(db),
    workspaceRoot,
    cacheRoot,
    ...(github ? { github } : {}),
  }
  const syncStore = createPostgresSyncStore(db, createPostgresWebhookStore(db))
  const conflictRequests = createPostgresConflictRequestStore(db)
  const conflictGitHub = conflictGitHubOf(github)

  const runner = await run({
    pgPool: db.$client,
    concurrency,
    parsedCronItems: [
      // Catches what webhooks missed: unbound installs and red builds.
      parseCronItem({ match: '* * * * *', task: GITHUB_SYNC_TASK, options: GITHUB_SYNC_JOB }),
      ...parseCrontab(
        [
          '0 * * * * cleanup_oauth_states',
          '*/15 * * * * reap_abandoned_runs',
          // Scans repositories daily for dependency vulnerabilities.
          '0 2 * * * security_scan ?jobKey=security_scan&jobKeyMode=preserve_run_at&max=1',
          // A claim older than ten minutes belongs to a worker that is gone.
          '* * * * * sweep_hitl_publishing ?jobKey=sweep_hitl_publishing&jobKeyMode=preserve_run_at&max=1',
          // Sweeps expired worker leases and reclaims or fails runs.
          '* * * * * reclaim_expired_leases ?jobKey=reclaim_expired_leases&jobKeyMode=preserve_run_at&max=1',
        ].join('\n'),
      ),
    ],
    taskList: {
      graph_step: async (payload, helpers) => {
        await graphStep(payload, helpers, deps)
      },
      reclaim_expired_leases: async (_payload, helpers) => {
        const result = await reclaimExpiredLeases(db)
        if (result.reclaimed.length > 0 || result.failed.length > 0) {
          helpers.logger.info('reclaimed expired leases', {
            reclaimedCount: result.reclaimed.length,
            failedCount: result.failed.length,
            reclaimed: result.reclaimed,
            failed: result.failed,
          })
        }
      },
      security_scan: async (payload, helpers) => {
        if (!github) {
          helpers.logger.info('security scan skipped: GitHub App is not configured')
          return
        }
        await securityScanStep(payload, helpers, {
          db,
          github,
          codeScan: createGitHubCodeScan(github),
        })
      },
      cleanup_oauth_states: async (_payload, helpers) => {
        const deleted = await drainExpiredOAuthStates(() => deleteExpiredOAuthStates(db))
        helpers.logger.info('expired OAuth states deleted', { deleted })
      },
      reap_abandoned_runs: async (_payload, helpers) => {
        const ended = await failAbandonedRuns(db)
        if (ended > 0) helpers.logger.info('abandoned runs failed', { ended })
      },
      conflict_request: async (payload, helpers) => {
        const outcome = await conflictRequestStep(payload, {
          store: conflictRequests,
          github: conflictGitHub,
          logger: helpers.logger,
        })
        if (outcome) helpers.logger.info('conflict request answered', { ...outcome })
      },
      [GITHUB_SYNC_TASK]: async (_payload, helpers) => {
        await syncStep(helpers, { github, store: syncStore })
      },
      sweep_hitl_publishing: async (_payload, helpers) => {
        if (!github) {
          helpers.logger.info('hitl sweep skipped: GitHub App is not configured')
          return
        }
        const runIds = await stuckPublishingRunIds(db, new Date())
        await sweepPublishingRuns(runIds, {
          logger: helpers.logger,
          recoverPublishingRun: (runId) => recoverPublishingRun(db, runId),
          settleHitlMerge: (runId) => settleHitlMerge(db, runId),
          revertClaim: (runId) => revertClaim(db, runId),
          pullRequestState: ({ installationId, owner, name, prNumber }) =>
            github.pullRequestState({ installationId, owner, name, prNumber }),
        })
      },
      hitl_merge: async (payload, helpers) => {
        await hitlMergeStep(payload, helpers, {
          claimForMerge: (runId) => claimForMerge(db, runId),
          settleHitlMerge: (runId) => settleHitlMerge(db, runId),
          revertClaim: (runId) => revertClaim(db, runId),
          recoverPublishingRun: (runId) => recoverPublishingRun(db, runId),
          mergePr: async ({ installationId, owner, name, prNumber, headRef, headSha }) => {
            if (!github) throw new Error('GitHub App not configured')
            await github.mergePullRequest({
              installationId,
              owner,
              name,
              prNumber,
              headRef,
              headSha,
              commitTitle: `Adamant merge (#${prNumber})`,
            })
          },
          pullRequestState: async ({ installationId, owner, name, prNumber }) => {
            if (!github) throw new Error('GitHub App not configured')
            return github.pullRequestState({ installationId, owner, name, prNumber })
          },
        })
      },
    },
  })
  // Whatever happened while the worker was down is read now, not a minute from now.
  await runner.addJob(GITHUB_SYNC_TASK, {}, GITHUB_SYNC_JOB)
  await runner.addJob('sweep_hitl_publishing', {}, SWEEP_JOB)

  console.log(`@adamant/worker connected and waiting for jobs (concurrency ${concurrency})`)

  await runner.promise
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(path.resolve(entry)).href
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    console.error('@adamant/worker crashed', error)
    process.exit(1)
  })
}
