import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, sql } from 'drizzle-orm'
import { type ConflictRepair, type VulnerabilityRepair } from '@adamant/contract'
import { type WebhookStore } from '../api/services/webhookStore.ts'
import { HEAL_ATTEMPT_CEILING, isRepeatedDiffNotice } from '../agent/repeated-diff.ts'
import {
  auditEvents,
  conflictResolutions,
  githubInstallations,
  patchAttempts,
  prPublications,
  repositories,
  repositoryHealSettings,
  runs,
  securityFindings,
  type Db,
} from '../db/client.ts'
import { enqueueGraphStep } from '../api/services/jobs.ts'
import { resolveDurableGraphStepPayload } from '../api/services/run-job-payload.ts'
import { mapLimit } from '../shared/concurrency.ts'
import { type GitHubClient } from './github.ts'
import { reopenFindingsForDeadRun } from '../security/scan.ts'
import { createUnifiedDiff, updatePackageLockJson } from '../security/upgrade.ts'

/** How often the sync puts one failed heal back for a commit that is still red. */
const MAX_AUTOMATIC_RETRIES = 2

/**
 * Webhooks are the fast path, not the only one. GitHub does not redeliver a delivery
 * that failed or went to the wrong URL, so a missed `installation` event left the CLI
 * waiting on an install forever, and a missed `workflow_run` left a red build unhealed.
 * This reads the same facts from GitHub's API: which repositories the App is on, and
 * whether each default branch's newest commit has a failed workflow. A heal it queues
 * uses the webhook's idempotency key, so the two paths never heal one commit twice.
 *
 * It also settles heals left for review (manual mode): a PR merged by hand marks the
 * run succeeded, one closed without merging marks it aborted.
 */
export type SyncGitHub = Pick<
  GitHubClient,
  | 'listInstallations'
  | 'listInstallationRepositories'
  | 'headWorkflowRuns'
  | 'pullRequestState'
  | 'conflictingPullRequests'
  | 'getFileContents'
>

export interface VulnerabilityCandidate {
  readonly findingId: string
  readonly packageName: string
  readonly installedVersion: string
  readonly fixedVersion: string
  readonly advisoryId: string
  readonly cveAliases: readonly string[]
  readonly severity: 'critical' | 'high' | 'moderate' | 'low'
  readonly scannedSha: string
}

export interface ReviewRun {
  readonly runId: string
  readonly owner: string
  readonly name: string
  readonly installationId: string
  readonly prNumber: number
  /** The commit the sandbox passed. Null when the publication never recorded one. */
  readonly headSha: string | null
}

export interface SyncStore extends Pick<
  WebhookStore,
  'upsertInstallation' | 'upsertRepository' | 'createQueuedRun' | 'recordAudit'
> {
  /** A queued run and its audit row land together or not at all. */
  transaction<T>(
    callback: (store: Pick<WebhookStore, 'createQueuedRun' | 'recordAudit'>) => Promise<T>,
  ): Promise<T>
  /** Runs whose PR is open and waiting for a person. */
  awaitingReview(): Promise<ReviewRun[]>
  /**
   * Puts a heal that failed on this commit back in the queue as the same run, so a commit that is
   * still red gets another go with its earlier attempts. Null when there is nothing to retry or
   * the retries are used up. Absent in tests that never retry.
   */
  retryFailed?(repositoryId: string, sourceSha: string): Promise<string | null>
  /**
   * False when the run already left review, as when the merge webhook got there first.
   * `succeeded` also requires `merged` to be the tested head; a mismatch leaves the run
   * in review and does not mark a security finding fixed.
   */
  finishReview(
    runId: string,
    status: 'succeeded' | 'aborted',
    prNumber: number,
    merged?: { headSha: string; headRef: string; headRepoFullName: string | null },
  ): Promise<boolean>
  /** Critical and high security findings with a fixed version available to repair. */
  listFixableFindings?(repositoryId: string): Promise<VulnerabilityCandidate[]>
  /** How many security PRs / runs are currently open for this repo. */
  countOpenSecurityRuns?(repositoryId: string): Promise<number>
  /** Marks a finding fixing and links it to the queued run. */
  markFindingFixing?(findingId: string, runId: string): Promise<void>
  /** Whether the sync resolves this repository's conflicting pull requests on its own. */
  resolvesConflicts?(repositoryId: string): Promise<boolean>
  /** Lists a conflict heal the sync queued beside the ones people asked for. */
  recordAutomaticConflict?(
    repositoryId: string,
    runId: string,
    repair: ConflictRepair,
  ): Promise<void>
}

export interface SyncReport {
  readonly installations: number
  readonly repositories: number
  readonly queued: string[]
  readonly reviewed: string[]
  readonly errors: string[]
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function syncGithub(
  github: SyncGitHub,
  store: SyncStore,
  newRunId: () => string = randomUUID,
): Promise<SyncReport> {
  const report = {
    installations: 0,
    repositories: 0,
    queued: [] as string[],
    reviewed: [] as string[],
    errors: [] as string[],
  }

  for (const installation of await github.listInstallations()) {
    // A suspended installation cannot mint tokens; its rows stay for history.
    if (installation.suspended) continue
    try {
      const installationRowId = await store.upsertInstallation({
        githubInstallationId: installation.id,
        accountLogin: installation.accountLogin,
        accountType: installation.accountType,
        ...(installation.accountId === null ? {} : { accountGithubId: installation.accountId }),
      })
      report.installations += 1

      const listed = await github.listInstallationRepositories(String(installation.id))
      for (const repo of listed) {
        const repositoryRowId = await store.upsertRepository({
          installationId: installationRowId,
          githubRepoId: repo.id,
          owner: repo.owner,
          name: repo.name,
          defaultBranch: repo.defaultBranch,
        })
        report.repositories += 1
        // Nothing can be pushed to an archived repository.
        if (repo.archived) continue
        try {
          const runId = await queueRedHead(github, store, newRunId, {
            installationId: String(installation.id),
            repositoryRowId,
            githubRepoId: repo.id,
            owner: repo.owner,
            name: repo.name,
            defaultBranch: repo.defaultBranch,
          })
          if (runId) report.queued.push(runId)
          // Switched off per repository; a person can still ask for one.
          const resolveConflicts = (await store.resolvesConflicts?.(repositoryRowId)) ?? true
          if (github.conflictingPullRequests && resolveConflicts) {
            for (const conflictRepair of await github.conflictingPullRequests({
              installationId: String(installation.id),
              owner: repo.owner,
              name: repo.name,
            })) {
              const conflictRun = await store.transaction(async (tx) => {
                const queued = await tx.createQueuedRun({
                  runId: newRunId(),
                  repositoryId: repositoryRowId,
                  sourceSha: conflictRepair.sourceSha,
                  idempotencyKey: `conflict:${conflictRepair.prNumber}:${conflictRepair.sourceSha}:${conflictRepair.targetSha}`,
                  conflictRepair,
                })
                if (queued)
                  await tx.recordAudit(queued, 'run.queued', {
                    via: 'conflict-sync',
                    conflictRepair,
                    repository: `${repo.owner}/${repo.name}`,
                  })
                return queued
              })
              if (conflictRun) {
                report.queued.push(conflictRun)
                await store.recordAutomaticConflict?.(repositoryRowId, conflictRun, conflictRepair)
              }
            }
          }

          if (store.listFixableFindings && store.countOpenSecurityRuns) {
            const openRuns = await store.countOpenSecurityRuns(repositoryRowId)
            let allowedSlots = Math.max(0, 3 - openRuns)
            if (allowedSlots > 0) {
              const findings = await store.listFixableFindings(repositoryRowId)
              const packagesSeen = new Set<string>()

              for (const vuln of findings) {
                if (allowedSlots <= 0) break
                if (packagesSeen.has(vuln.packageName)) continue
                packagesSeen.add(vuln.packageName)

                let upgradeDiff: string | undefined
                if (github.getFileContents) {
                  const pnpmContent = await github.getFileContents({
                    installationId: String(installation.id),
                    owner: repo.owner,
                    name: repo.name,
                    path: 'pnpm-lock.yaml',
                    ref: vuln.scannedSha,
                  })
                  if (pnpmContent) {
                    const escapedPkg = vuln.packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                    const regex = new RegExp(`(/${escapedPkg}@)[^:\\s]+`, 'g')
                    const newPnpm = pnpmContent.replace(regex, `$1${vuln.fixedVersion}`)
                    upgradeDiff = createUnifiedDiff('pnpm-lock.yaml', pnpmContent, newPnpm)
                  } else {
                    const npmContent = await github.getFileContents({
                      installationId: String(installation.id),
                      owner: repo.owner,
                      name: repo.name,
                      path: 'package-lock.json',
                      ref: vuln.scannedSha,
                    })
                    if (npmContent) {
                      const newNpm = updatePackageLockJson(
                        npmContent,
                        vuln.packageName,
                        vuln.fixedVersion,
                      )
                      upgradeDiff = createUnifiedDiff('package-lock.json', npmContent, newNpm)
                    }
                  }
                }

                const vulnerabilityRepair: VulnerabilityRepair = {
                  findingId: vuln.findingId,
                  packageName: vuln.packageName,
                  installedVersion: vuln.installedVersion,
                  fixedVersion: vuln.fixedVersion,
                  advisoryId: vuln.advisoryId,
                  cveAliases: [...vuln.cveAliases],
                  severity: vuln.severity,
                  targetBranch: repo.defaultBranch,
                  targetSha: vuln.scannedSha,
                }

                const securityRunId = await store.transaction(async (tx) => {
                  const queued = await tx.createQueuedRun({
                    runId: newRunId(),
                    repositoryId: repositoryRowId,
                    sourceSha: vuln.scannedSha,
                    idempotencyKey: `security:${vuln.findingId}:${vuln.scannedSha}`,
                    vulnerabilityRepair,
                    ...(upgradeDiff ? { upgradeDiff } : {}),
                  })
                  if (queued) {
                    await tx.recordAudit(queued, 'run.queued', {
                      via: 'security-sync',
                      vulnerabilityRepair,
                      // Resume and lease recovery rebuild the job from this event.
                      ...(upgradeDiff ? { upgradeDiff } : {}),
                      repository: `${repo.owner}/${repo.name}`,
                    })
                  }
                  return queued
                })

                if (securityRunId) {
                  // After the commit: the store writes on its own connection, which could not
                  // see the run inside the transaction, so the update failed its foreign key,
                  // rolled the run back, and no automatic vulnerability heal ever started.
                  await store.markFindingFixing?.(vuln.findingId, securityRunId)
                  report.queued.push(securityRunId)
                  allowedSlots -= 1
                }
              }
            }
          }
        } catch (error) {
          report.errors.push(`${repo.owner}/${repo.name}: ${message(error)}`)
        }
      }
    } catch (error) {
      report.errors.push(`installation ${installation.id}: ${message(error)}`)
    }
  }

  const awaiting = await store.awaitingReview()
  await mapLimit(awaiting, 6, async (run) => {
    try {
      const pr = await github.pullRequestState(run)
      const tested =
        pr.merged &&
        run.headSha !== null &&
        pr.headSha.toLowerCase() === run.headSha.toLowerCase() &&
        pr.headRef === `adamant/${run.runId}` &&
        pr.headRepoFullName === `${run.owner}/${run.name}`.toLowerCase()
      const outcome = tested ? 'succeeded' : !pr.merged && pr.state === 'closed' ? 'aborted' : null
      if (
        outcome &&
        (await store.finishReview(run.runId, outcome, run.prNumber, {
          headSha: pr.headSha,
          headRef: pr.headRef,
          headRepoFullName: pr.headRepoFullName,
        }))
      ) {
        report.reviewed.push(run.runId)
      }
    } catch (error) {
      report.errors.push(`run ${run.runId}: ${message(error)}`)
    }
  })

  return report
}

/**
 * The same test the webhook applies (failedOnDefaultBranch): a failed run on the
 * default branch of this repository, not a fork's. Only the newest commit counts; a
 * failure an older commit already fixed is not a red build.
 */
async function queueRedHead(
  github: SyncGitHub,
  store: SyncStore,
  newRunId: () => string,
  repo: {
    installationId: string
    repositoryRowId: string
    githubRepoId: number
    owner: string
    name: string
    defaultBranch: string
  },
): Promise<string | null> {
  const head = await github.headWorkflowRuns({
    installationId: repo.installationId,
    owner: repo.owner,
    name: repo.name,
    branch: repo.defaultBranch,
  })
  if (!head) return null
  const failed = head.runs.filter(
    (run) =>
      run.conclusion === 'failure' &&
      run.headBranch === repo.defaultBranch &&
      run.headRepositoryId === repo.githubRepoId,
  )
  if (failed.length === 0) return null

  return store.transaction(async (tx) => {
    const runId = await tx.createQueuedRun({
      runId: newRunId(),
      repositoryId: repo.repositoryRowId,
      sourceSha: head.headSha,
      idempotencyKey: `workflow_run:${head.headSha}`,
    })
    // The commit already has a run. When that heal failed and the build is still red, it tries
    // again; a green head never got here, so a fixed commit is left alone.
    if (!runId) return store.retryFailed?.(repo.repositoryRowId, head.headSha) ?? null
    await tx.recordAudit(runId, 'run.queued', {
      sourceSha: head.headSha,
      repository: `${repo.owner}/${repo.name}`,
      // Says the heal came from the sync, not a webhook, when someone asks why.
      via: 'sync',
      workflows: failed.map((run) => run.name),
    })
    return runId
  })
}

export function createPostgresSyncStore(db: Db, webhookStore: WebhookStore): SyncStore {
  return {
    transaction: (callback) => webhookStore.transaction(callback),
    upsertInstallation: (input) => webhookStore.upsertInstallation(input),
    upsertRepository: (input) => webhookStore.upsertRepository(input),
    createQueuedRun: (input) => webhookStore.createQueuedRun(input),
    recordAudit: (runId, eventType, payload) => webhookStore.recordAudit(runId, eventType, payload),

    async resolvesConflicts(repositoryId) {
      const [row] = await db
        .select({ resolveConflicts: repositoryHealSettings.resolveConflicts })
        .from(repositoryHealSettings)
        .where(eq(repositoryHealSettings.repositoryId, repositoryId))
        .limit(1)
      return row?.resolveConflicts ?? true
    },

    async recordAutomaticConflict(repositoryId, runId, repair) {
      await db.insert(conflictResolutions).values({
        repositoryId,
        trigger: 'automatic',
        status: 'queued',
        runId,
        prNumber: repair.prNumber ?? null,
        sourceBranch: repair.sourceBranch,
        targetBranch: repair.targetBranch,
        sourceSha: repair.sourceSha,
        targetSha: repair.targetSha,
      })
    },

    async awaitingReview() {
      const rows = await db
        .select({
          runId: runs.id,
          owner: repositories.owner,
          name: repositories.name,
          installationId: githubInstallations.githubInstallationId,
          prNumber: prPublications.githubPrNumber,
          headSha: prPublications.headSha,
        })
        .from(runs)
        .innerJoin(prPublications, eq(prPublications.runId, runs.id))
        .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
        .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
        .where(eq(runs.status, 'awaiting_hitl'))
      return rows.map((row) => ({ ...row, installationId: String(row.installationId) }))
    },

    retryFailed(repositoryId, sourceSha) {
      return db.transaction(async (tx) => {
        const [failed] = await tx
          .select({
            id: runs.id,
            kind: runs.kind,
            repositoryId: runs.repositoryId,
            sourceSha: runs.sourceSha,
            idempotencyKey: runs.idempotencyKey,
          })
          .from(runs)
          .where(
            and(
              eq(runs.repositoryId, repositoryId),
              eq(runs.sourceSha, sourceSha),
              eq(runs.status, 'failed'),
            ),
          )
          .orderBy(desc(runs.createdAt))
          .limit(1)
          .for('update')
        if (!failed) return null
        const [policy] = await tx
          .select({
            automatic: repositoryHealSettings.automatic,
          })
          .from(repositoryHealSettings)
          .where(eq(repositoryHealSettings.repositoryId, repositoryId))
          .limit(1)
        if (policy?.automatic === false) return null
        const [tried] = await tx
          .select({ retries: count() })
          .from(auditEvents)
          .where(and(eq(auditEvents.runId, failed.id), eq(auditEvents.eventType, 'run.resumed')))
        if ((tried?.retries ?? 0) >= MAX_AUTOMATIC_RETRIES) return null
        const [latest] = await tx
          .select({
            attemptNumber: patchAttempts.attemptNumber,
            reason: patchAttempts.failureReason,
          })
          .from(patchAttempts)
          .where(eq(patchAttempts.runId, failed.id))
          .orderBy(desc(patchAttempts.attemptNumber))
          .limit(1)
        // Another pass would resubmit the rejected diff, or the heal already used its budget.
        if (
          latest &&
          (isRepeatedDiffNotice(latest.reason) || latest.attemptNumber >= HEAL_ATTEMPT_CEILING)
        ) {
          return null
        }
        const jobPayload = await resolveDurableGraphStepPayload(tx, failed)
        await tx
          .update(runs)
          .set({ status: 'queued', updatedAt: new Date(), version: sql`${runs.version} + 1` })
          .where(eq(runs.id, failed.id))
        await enqueueGraphStep(
          tx,
          failed.id,
          jobPayload.modelSettings,
          jobPayload.conflictRepair,
          jobPayload.vulnerabilityRepair,
          jobPayload.upgradeDiff,
          jobPayload.codeVulnerabilityRepair,
        )
        await tx.insert(auditEvents).values({
          runId: failed.id,
          eventType: 'run.resumed',
          payload: { via: 'sync', reason: 'The check is still red.' },
        })
        return failed.id
      })
    },

    finishReview(runId, status, prNumber, merged) {
      return db.transaction(async (tx) => {
        if (status === 'succeeded') {
          const [pub] = await tx
            .select({
              headSha: prPublications.headSha,
              owner: repositories.owner,
              name: repositories.name,
            })
            .from(runs)
            .innerJoin(prPublications, eq(prPublications.runId, runs.id))
            .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
            .where(eq(runs.id, runId))
            .limit(1)
          const matches =
            pub?.headSha &&
            merged &&
            merged.headSha.toLowerCase() === pub.headSha.toLowerCase() &&
            merged.headRef === `adamant/${runId}` &&
            merged.headRepoFullName?.toLowerCase() === `${pub.owner}/${pub.name}`.toLowerCase()
          if (!matches) return false
        }
        const updated = await tx
          .update(runs)
          .set({ status, updatedAt: new Date(), version: sql`${runs.version} + 1` })
          .where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_hitl')))
          .returning({ id: runs.id })
        if (updated.length !== 1) return false
        await tx.insert(auditEvents).values({
          runId,
          eventType: status === 'succeeded' ? 'run.merged' : 'run.aborted',
          payload:
            status === 'succeeded'
              ? { prNumber, by: 'review' }
              : { prNumber, reason: 'The PR was closed without merging.' },
        })
        if (status === 'succeeded') {
          await tx
            .update(securityFindings)
            .set({ status: 'fixed', updatedAt: new Date() })
            .where(eq(securityFindings.runId, runId))
        } else if (status === 'aborted') {
          await reopenFindingsForDeadRun(tx, runId)
        }
        return true
      })
    },

    async listFixableFindings(repositoryId) {
      const rows = await db
        .select()
        .from(securityFindings)
        .where(
          and(
            eq(securityFindings.repositoryId, repositoryId),
            eq(securityFindings.status, 'open'),
            sql`${securityFindings.severity} in ('critical', 'high')`,
            sql`${securityFindings.fixedVersion} is not null`,
          ),
        )
      return rows.map((r) => ({
        findingId: r.id,
        packageName: r.packageName,
        installedVersion: r.installedVersion,
        fixedVersion: r.fixedVersion ?? '',
        advisoryId: r.advisoryId,
        cveAliases: r.cveAliases ?? [],
        severity: r.severity as 'critical' | 'high' | 'moderate' | 'low',
        scannedSha: r.scannedSha,
      }))
    },

    async countOpenSecurityRuns(repositoryId) {
      const [row] = await db
        .select({ total: count() })
        .from(runs)
        .where(
          and(
            eq(runs.repositoryId, repositoryId),
            eq(runs.kind, 'security'),
            sql`${runs.status} in ('queued', 'running', 'awaiting_hitl')`,
          ),
        )
      return row?.total ?? 0
    },

    async markFindingFixing(findingId, runId) {
      await db
        .update(securityFindings)
        .set({ status: 'fixing', runId, updatedAt: new Date() })
        .where(eq(securityFindings.id, findingId))
    },
  }
}
