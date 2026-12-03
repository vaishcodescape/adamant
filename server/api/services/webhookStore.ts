import {
  DEFAULT_REPOSITORY_HEAL_SETTINGS,
  HEAL_WINDOW_MS,
  RepositoryHealSettingsSchema,
  healAllowance,
  type CodeVulnerabilityRepair,
  type ConflictRepair,
  type VulnerabilityRepair,
} from '@adamant/contract'
import { and, desc, eq, gt, ne, sql } from 'drizzle-orm'
import {
  auditEvents,
  githubInstallations,
  prPublications,
  repositories,
  repositoryHealSettings,
  runs,
  webhookDeliveries,
  type Db,
} from '../../db/client.ts'
import { countsTowardHealLimit } from './heal-limit.ts'
import { enqueueGraphStep } from './jobs.ts'
import { enqueueSecurityScan } from '../../security/enqueue.ts'
import { markRepositoryScan } from '../../security/scan-status.ts'

/**
 * Everything the webhook handler writes. The Postgres implementation is what
 * runs; the in-memory one keeps the handler testable without a database.
 *
 * Deduplication is a database guarantee, not app logic: the unique index on
 * `github_delivery_id` decides, so two concurrent deliveries of the same event
 * cannot both start a run.
 */
export interface DeliveryInput {
  readonly deliveryId: string
  readonly eventType: string
  readonly installationId: string | null
  readonly repositoryId: string | null
  readonly payloadDigest: string
}

export interface InstallationInput {
  readonly githubInstallationId: number
  readonly accountLogin: string
  readonly accountType: string
  /** The account's numeric GitHub id; links the installation to a signed-in user. */
  readonly accountGithubId?: number
  /** Who installed the App; only `installation.created` names them. */
  readonly installedByGithubId?: number
}

export interface RepositoryInput {
  readonly installationId: string
  readonly githubRepoId: number
  readonly owner: string
  readonly name: string
  /**
   * Null when the source did not say (`installation` payloads list repositories
   * without one). The row then keeps what it has, or the column's default.
   */
  readonly defaultBranch: string | null
}

export interface QueuedRunInput {
  readonly runId: string
  readonly repositoryId: string
  readonly sourceSha: string
  readonly idempotencyKey: string
  readonly conflictRepair?: ConflictRepair
  readonly vulnerabilityRepair?: VulnerabilityRepair
  readonly upgradeDiff?: string
  readonly codeVulnerabilityRepair?: CodeVulnerabilityRepair
  readonly correlationId?: string
}

export interface AwaitingDeployInput {
  readonly repositoryId: string
  readonly workflowPath: string
  /** When the deploy run started: one that began before the merge deployed the old code. */
  readonly startedAt: Date
  /** The commit the workflow ran. It has to be the merge commit of the heal's pull request. */
  readonly headSha: string
}

export interface WorkflowCompletion {
  readonly repositoryId: string
  readonly workflowPath: string
  readonly headSha: string
  readonly startedAt: Date
  readonly conclusion: 'success' | 'failure' | 'cancelled' | 'timed_out'
  readonly workflowName: string | null
  readonly htmlUrl: string | null
}

/** Every way a heal's PR is recorded as merged: auto-merge, an approved review, a merge on GitHub. */
const MERGE_EVENTS = ['run.merged', 'run.succeeded', 'pull_request.merged'] as const

/** The pull request head GitHub reported when it merged. */
export interface MergedPullRequestHead {
  readonly headSha: string
  readonly headRef: string
  readonly headRepoFullName: string
}

function mergedHeadMatches(
  runId: string,
  expected: { headSha: string | null; owner: string; name: string },
  merged: MergedPullRequestHead,
): boolean {
  if (!expected.headSha) return false
  return (
    merged.headSha.toLowerCase() === expected.headSha.toLowerCase() &&
    merged.headRef === `adamant/${runId}` &&
    merged.headRepoFullName.toLowerCase() === `${expected.owner}/${expected.name}`.toLowerCase()
  )
}

export interface WebhookStore {
  transaction<T>(callback: (store: WebhookStore) => Promise<T>): Promise<T>
  upsertInstallation(input: InstallationInput): Promise<string>
  upsertRepository(input: RepositoryInput): Promise<string>
  /** False when this delivery id was already stored. */
  recordDelivery(input: DeliveryInput): Promise<boolean>
  markDeliveryProcessed(deliveryId: string, status: 'processed' | 'ignored'): Promise<void>
  /** Null when an identical idempotency key already created a run. */
  createQueuedRun(input: QueuedRunInput): Promise<string | null>
  findRunByPullRequest(repositoryId: string, prNumber: number): Promise<string | null>
  /**
   * The merged CD heal this deploy run can settle: same repository, same failed workflow file,
   * GitHub's merge time before the run started, and this commit is that pull request's merge
   * commit. A later terminal run of the same workflow can settle it again.
   */
  findAwaitingDeployRun(input: AwaitingDeployInput): Promise<string | null>
  /** A completed workflow whose merge webhook has not arrived yet. */
  rememberWorkflowCompletion(input: WorkflowCompletion): Promise<void>
  /** The newest remembered run of this workflow at this commit, or null. */
  workflowCompletion(
    repositoryId: string,
    workflowPath: string,
    headSha: string,
  ): Promise<WorkflowCompletion | null>
  /** The workflow file recorded when this heal was classified, or null. */
  workflowPathFor(runId: string): Promise<string | null>
  /**
   * Idempotent. A merge of our PR confirms the run only when GitHub's head is the tested
   * commit on `adamant/{runId}` in this repository. A mismatch does not change the run.
   * Returns whether the run is now `succeeded`.
   */
  markRunSucceeded(runId: string, merged: MergedPullRequestHead): Promise<boolean>
  recordAudit(
    runId: string | null,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<void>
}

/**
 * Records that the daily limit refused a heal, once per trigger: the sync asks again every
 * minute while the commit stays red, and one line saying so is enough.
 */
async function recordSkipOnce(
  tx: Pick<Db, 'select' | 'insert'>,
  input: QueuedRunInput,
  limit: number,
  nextHealAt: Date | null,
): Promise<void> {
  const [already] = await tx
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, 'heal.skipped'),
        sql`${auditEvents.payload}->>'repositoryId' = ${input.repositoryId}`,
        sql`${auditEvents.payload}->>'idempotencyKey' = ${input.idempotencyKey}`,
      ),
    )
    .limit(1)
  if (already) return
  await tx.insert(auditEvents).values({
    runId: null,
    eventType: 'heal.skipped',
    payload: {
      reason: 'daily-limit',
      repositoryId: input.repositoryId,
      sourceSha: input.sourceSha,
      idempotencyKey: input.idempotencyKey,
      limit,
      nextHealAt: nextHealAt?.toISOString() ?? null,
    },
  })
}

export function createPostgresWebhookStore(db: Db): WebhookStore {
  return {
    transaction(callback) {
      return db.transaction((tx) => callback(createPostgresWebhookStore(tx as unknown as Db)))
    },
    async upsertInstallation(input) {
      const rows = await db
        .insert(githubInstallations)
        .values({
          githubInstallationId: input.githubInstallationId,
          accountLogin: input.accountLogin,
          accountType: input.accountType,
          accountGithubId: input.accountGithubId ?? null,
          installedByGithubId: input.installedByGithubId ?? null,
        })
        .onConflictDoUpdate({
          target: githubInstallations.githubInstallationId,
          set: {
            accountLogin: input.accountLogin,
            // A payload without the id must not erase one already recorded.
            ...(input.accountGithubId === undefined
              ? {}
              : { accountGithubId: input.accountGithubId }),
            ...(input.installedByGithubId === undefined
              ? {}
              : { installedByGithubId: input.installedByGithubId }),
            updatedAt: new Date(),
          },
        })
        .returning({ id: githubInstallations.id })

      const id = rows[0]?.id
      if (!id) throw new Error('Could not upsert the GitHub installation')
      return id
    },

    /** Keyed on the numeric repo id so a rename or transfer updates in place. */
    async upsertRepository(input) {
      const rows = await db
        .insert(repositories)
        .values({
          installationId: input.installationId,
          githubRepoId: input.githubRepoId,
          owner: input.owner,
          name: input.name,
          ...(input.defaultBranch === null ? {} : { defaultBranch: input.defaultBranch }),
        })
        .onConflictDoUpdate({
          target: repositories.githubRepoId,
          set: {
            installationId: input.installationId,
            owner: input.owner,
            name: input.name,
            // An `installation` event names no branch. Writing `main` over the one a
            // `workflow_run` or the sync recorded made the heal PR target a branch
            // the repository does not have.
            ...(input.defaultBranch === null ? {} : { defaultBranch: input.defaultBranch }),
            updatedAt: new Date(),
          },
        })
        .returning({
          id: repositories.id,
          inserted: sql<boolean>`(xmax = 0)`.as('inserted'),
        })

      const row = rows[0]
      if (!row) throw new Error('Could not upsert the repository')
      // xmax = 0 is an insert. A rename or a repeated delivery must not scan again.
      const inserted = row.inserted === true || (row.inserted as unknown) === 't'
      if (inserted) {
        try {
          await markRepositoryScan(db, { repositoryId: row.id, status: 'queued' })
          await enqueueSecurityScan(db, row.id)
        } catch {
          // Connecting the repository still succeeds when the worker queue is absent.
        }
      }
      return row.id
    },

    async recordDelivery(input) {
      const rows = await db
        .insert(webhookDeliveries)
        .values({
          githubDeliveryId: input.deliveryId,
          eventType: input.eventType,
          installationId: input.installationId,
          repositoryId: input.repositoryId,
          payloadDigest: input.payloadDigest,
        })
        .onConflictDoNothing({ target: webhookDeliveries.githubDeliveryId })
        .returning({ id: webhookDeliveries.id })

      return rows.length > 0
    },

    async markDeliveryProcessed(deliveryId, status) {
      await db
        .update(webhookDeliveries)
        .set({ processingStatus: status, processedAt: new Date() })
        .where(eq(webhookDeliveries.githubDeliveryId, deliveryId))
    },

    async createQueuedRun(input) {
      return db.transaction(async (tx) => {
        // A repository without settings gets them now, with healing on, so there is always a
        // row to lock: a webhook and the sync racing on one repository then count the same runs.
        await tx
          .insert(repositoryHealSettings)
          .values({ repositoryId: input.repositoryId })
          .onConflictDoNothing()
        const [policy] = await tx
          .select()
          .from(repositoryHealSettings)
          .where(eq(repositoryHealSettings.repositoryId, input.repositoryId))
          .limit(1)
          .for('update')
        const settings = RepositoryHealSettingsSchema.parse(
          policy
            ? {
                automatic: policy.automatic,
                modelSettings: policy.modelSettings,
                maxHealsPerDay: policy.maxHealsPerDay,
              }
            : DEFAULT_REPOSITORY_HEAL_SETTINGS,
        )
        if (!settings.automatic) return null
        // A trigger that already has its run is a duplicate, not a heal the limit refused.
        const [existing] = await tx
          .select({ id: runs.id })
          .from(runs)
          .where(
            and(
              eq(runs.repositoryId, input.repositoryId),
              eq(runs.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1)
        if (existing) return null
        const now = new Date()
        const recent = await tx
          .select({ createdAt: runs.createdAt })
          .from(runs)
          .where(
            and(
              eq(runs.repositoryId, input.repositoryId),
              gt(runs.createdAt, new Date(now.getTime() - HEAL_WINDOW_MS)),
              countsTowardHealLimit,
            ),
          )
        const allowance = healAllowance(
          settings,
          recent.map((row) => row.createdAt),
          now,
        )
        if (!allowance.allowed) {
          await recordSkipOnce(tx, input, settings.maxHealsPerDay, allowance.nextHealAt)
          return null
        }
        const rows = await tx
          .insert(runs)
          .values({
            id: input.runId,
            repositoryId: input.repositoryId,
            sourceSha: input.sourceSha,
            targetBranch: `adamant/${input.runId}`,
            idempotencyKey: input.idempotencyKey,
            status: 'queued',
            kind: input.idempotencyKey.startsWith('conflict:')
              ? 'conflict'
              : input.idempotencyKey.startsWith('security:') ||
                  input.idempotencyKey.startsWith('code-security:')
                ? 'security'
                : 'ci',
          })
          .onConflictDoNothing()
          .returning({ id: runs.id })

        const runId = rows[0]?.id
        if (!runId) return null
        await enqueueGraphStep(
          tx,
          runId,
          settings.modelSettings,
          input.conflictRepair,
          input.vulnerabilityRepair,
          input.upgradeDiff,
          input.codeVulnerabilityRepair,
          input.correlationId,
        )
        return runId
      })
    },

    async findRunByPullRequest(repositoryId, prNumber) {
      const rows = await db
        .select({ runId: prPublications.runId })
        .from(prPublications)
        .where(
          and(
            eq(prPublications.repositoryId, repositoryId),
            eq(prPublications.githubPrNumber, prNumber),
          ),
        )
        .limit(1)

      return rows[0]?.runId ?? null
    },

    async findAwaitingDeployRun({ repositoryId, workflowPath, startedAt, headSha }) {
      const mergedAt = sql<Date>`(
        SELECT MIN((${auditEvents.payload}->>'mergedAt')::timestamptz) FROM ${auditEvents}
        WHERE ${auditEvents.runId} = ${runs.id}
          AND ${auditEvents.eventType} IN (${sql.join(
            MERGE_EVENTS.map((event) => sql`${event}`),
            sql`, `,
          )})
          AND ${auditEvents.payload}->>'mergedAt' IS NOT NULL
      )`
      const latestDeployStart = sql`(
        SELECT MAX((${auditEvents.payload}->>'startedAt')::timestamptz) FROM ${auditEvents}
        WHERE ${auditEvents.runId} = ${runs.id}
          AND ${auditEvents.eventType} IN ('run.deploy_recovered', 'run.deploy_failed')
      )`
      const started = startedAt.toISOString()
      const rows = await db
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.repositoryId, repositoryId),
            eq(runs.kind, 'cd'),
            eq(runs.status, 'succeeded'),
            sql`EXISTS (
              SELECT 1 FROM ${auditEvents}
              WHERE ${auditEvents.runId} = ${runs.id}
                AND ${auditEvents.eventType} = 'run.retrieved'
                AND ${auditEvents.payload}->>'workflowPath' = ${workflowPath}
            )`,
            sql`EXISTS (
              SELECT 1 FROM ${auditEvents}
              WHERE ${auditEvents.runId} = ${runs.id}
                AND ${auditEvents.eventType} IN (${sql.join(
                  MERGE_EVENTS.map((event) => sql`${event}`),
                  sql`, `,
                )})
                AND ${auditEvents.payload}->>'mergeCommitSha' = ${headSha}
            )`,
            sql`${mergedAt} < ${started}::timestamptz`,
            sql`(${latestDeployStart} IS NULL OR ${latestDeployStart} < ${started}::timestamptz)`,
          ),
        )
        .orderBy(desc(mergedAt))
        .limit(1)

      return rows[0]?.id ?? null
    },

    async rememberWorkflowCompletion(input) {
      await db.insert(auditEvents).values({
        runId: null,
        eventType: 'workflow.completed',
        payload: {
          repositoryId: input.repositoryId,
          workflowPath: input.workflowPath,
          headSha: input.headSha,
          startedAt: input.startedAt.toISOString(),
          conclusion: input.conclusion,
          workflowName: input.workflowName,
          htmlUrl: input.htmlUrl,
        },
      })
    },

    async workflowCompletion(repositoryId, workflowPath, headSha) {
      const rows = await db
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, 'workflow.completed'),
            sql`${auditEvents.payload}->>'repositoryId' = ${repositoryId}`,
            sql`${auditEvents.payload}->>'workflowPath' = ${workflowPath}`,
            sql`${auditEvents.payload}->>'headSha' = ${headSha}`,
          ),
        )
        .orderBy(desc(auditEvents.createdAt))
        .limit(1)
      const payload = rows[0]?.payload
      if (!payload || typeof payload !== 'object') return null
      const record = payload as Record<string, unknown>
      const startedAt = new Date(typeof record.startedAt === 'string' ? record.startedAt : '')
      const conclusion = record.conclusion
      if (
        Number.isNaN(startedAt.getTime()) ||
        (conclusion !== 'success' &&
          conclusion !== 'failure' &&
          conclusion !== 'cancelled' &&
          conclusion !== 'timed_out')
      ) {
        return null
      }
      return {
        repositoryId,
        workflowPath,
        headSha,
        startedAt,
        conclusion,
        workflowName: typeof record.workflowName === 'string' ? record.workflowName : null,
        htmlUrl: typeof record.htmlUrl === 'string' ? record.htmlUrl : null,
      }
    },

    async workflowPathFor(runId) {
      const rows = await db
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(and(eq(auditEvents.runId, runId), eq(auditEvents.eventType, 'run.retrieved')))
        .orderBy(desc(auditEvents.createdAt))
        .limit(1)
      const payload = rows[0]?.payload
      if (!payload || typeof payload !== 'object') return null
      const path = (payload as Record<string, unknown>).workflowPath
      return typeof path === 'string' && path.length > 0 ? path : null
    },

    async markRunSucceeded(runId, merged) {
      const [row] = await db
        .select({
          headSha: prPublications.headSha,
          owner: repositories.owner,
          name: repositories.name,
          status: runs.status,
        })
        .from(runs)
        .innerJoin(prPublications, eq(prPublications.runId, runs.id))
        .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
        .where(eq(runs.id, runId))
        .limit(1)
      // A mismatch, a missing publication, or a run stopped from the app stays as it is.
      // `failed` is included so a timeout after a real merge of the tested head can settle,
      // and excluded from promotion when the head does not match.
      if (!row || row.status === 'aborted' || !mergedHeadMatches(runId, row, merged)) return false
      if (row.status === 'succeeded') return true
      await db
        .update(runs)
        .set({
          status: 'succeeded',
          updatedAt: new Date(),
          version: sql`${runs.version} + 1`,
        })
        .where(and(eq(runs.id, runId), ne(runs.status, 'aborted')))
      return true
    },

    async recordAudit(runId, eventType, payload) {
      await db.insert(auditEvents).values({ runId, eventType, payload })
    },
  }
}

export interface MemoryWebhookStore extends WebhookStore {
  readonly deliveries: Map<string, DeliveryInput>
  readonly queuedRuns: QueuedRunInput[]
  readonly enqueuedRuns: string[]
  readonly audits: { runId: string | null; eventType: string }[]
  /** Seeded by tests so a merged-PR delivery can find a run. */
  readonly publishedPrs: Map<string, string>
  /** The tested head a merge must match before the run can succeed. Keyed by run id. */
  readonly publishedHeads: Map<string, MergedPullRequestHead & { owner: string; name: string }>
  readonly runStatuses: Map<string, string>
  readonly runKinds: Map<string, string>
  readonly runRepos: Map<string, string>
  /** A cd run's failed deploy workflow file, as its `run.retrieved` audit names it. */
  readonly deployWorkflows: Map<string, string>
  /** When a run's PR merged, from GitHub's `merged_at` when the webhook named it. */
  readonly mergedAtByRun: Map<string, Date>
  /** The merge commit a later deploy workflow has to run. */
  readonly mergeCommitByRun: Map<string, string>
  /** When the newest recorded deploy workflow for a run started. */
  readonly deployStartedAtByRun: Map<string, Date>
  readonly boundRepoIds: number[]
  /** Every upsert as it was asked for, so a test can see what a payload said. */
  readonly boundRepositories: RepositoryInput[]
  readonly boundInstallations: InstallationInput[]
}

export function createMemoryWebhookStore(): MemoryWebhookStore {
  const deliveries = new Map<string, DeliveryInput>()
  const queuedRuns: QueuedRunInput[] = []
  const enqueuedRuns: string[] = []
  const audits: { runId: string | null; eventType: string }[] = []
  const publishedPrs = new Map<string, string>()
  const publishedHeads = new Map<string, MergedPullRequestHead & { owner: string; name: string }>()
  const runStatuses = new Map<string, string>()
  const runKinds = new Map<string, string>()
  const runRepos = new Map<string, string>()
  const deployWorkflows = new Map<string, string>()
  const mergedAtByRun = new Map<string, Date>()
  const mergeCommitByRun = new Map<string, string>()
  const deployStartedAtByRun = new Map<string, Date>()
  const workflowCompletions: WorkflowCompletion[] = []
  const boundRepoIds: number[] = []
  const boundRepositories: RepositoryInput[] = []
  const boundInstallations: InstallationInput[] = []
  const installations = new Map<number, string>()
  const repos = new Map<number, string>()
  const idempotencyKeys = new Set<string>()

  const store: MemoryWebhookStore = {
    deliveries,
    queuedRuns,
    enqueuedRuns,
    audits,
    publishedPrs,
    publishedHeads,
    runStatuses,
    runKinds,
    runRepos,
    deployWorkflows,
    mergedAtByRun,
    mergeCommitByRun,
    deployStartedAtByRun,
    boundRepoIds,
    boundRepositories,
    boundInstallations,
    transaction(callback) {
      return callback(store)
    },
    async upsertInstallation(input) {
      boundInstallations.push(input)
      const existing = installations.get(input.githubInstallationId)
      if (existing) return existing
      const id = `installation-${input.githubInstallationId}`
      installations.set(input.githubInstallationId, id)
      return id
    },
    async upsertRepository(input) {
      boundRepositories.push(input)
      if (!boundRepoIds.includes(input.githubRepoId)) boundRepoIds.push(input.githubRepoId)
      const existing = repos.get(input.githubRepoId)
      if (existing) return existing
      const id = `repository-${input.githubRepoId}`
      repos.set(input.githubRepoId, id)
      return id
    },
    async recordDelivery(input) {
      if (deliveries.has(input.deliveryId)) return false
      deliveries.set(input.deliveryId, input)
      return true
    },
    async markDeliveryProcessed() {},
    async createQueuedRun(input) {
      // Per repository, as the Postgres index is: a fork and its upstream share
      // SHAs, so `workflow_run:{sha}` alone would drop the second repository's run.
      const key = JSON.stringify([input.repositoryId, input.idempotencyKey])
      if (idempotencyKeys.has(key)) return null
      idempotencyKeys.add(key)
      queuedRuns.push(input)
      enqueuedRuns.push(input.runId)
      runKinds.set(
        input.runId,
        input.idempotencyKey.startsWith('conflict:')
          ? 'conflict'
          : input.idempotencyKey.startsWith('security:') ||
              input.idempotencyKey.startsWith('code-security:')
            ? 'security'
            : 'ci',
      )
      runRepos.set(input.runId, input.repositoryId)
      return input.runId
    },
    async findRunByPullRequest(repositoryId, prNumber) {
      return publishedPrs.get(`${repositoryId}#${prNumber}`) ?? null
    },
    async findAwaitingDeployRun({ repositoryId, workflowPath, startedAt, headSha }) {
      let found: { runId: string; mergedAt: Date } | null = null
      for (const [runId, deploy] of deployWorkflows) {
        const mergedAt = mergedAtByRun.get(runId)
        const previousDeploy = deployStartedAtByRun.get(runId)
        if (
          runRepos.get(runId) !== repositoryId ||
          runKinds.get(runId) !== 'cd' ||
          runStatuses.get(runId) !== 'succeeded' ||
          deploy !== workflowPath ||
          mergeCommitByRun.get(runId) !== headSha ||
          mergedAt === undefined ||
          mergedAt >= startedAt ||
          (previousDeploy !== undefined && previousDeploy >= startedAt)
        ) {
          continue
        }
        if (!found || mergedAt > found.mergedAt) found = { runId, mergedAt }
      }
      return found?.runId ?? null
    },

    async rememberWorkflowCompletion(input) {
      workflowCompletions.push(input)
    },

    async workflowCompletion(repositoryId, workflowPath, headSha) {
      let found: WorkflowCompletion | null = null
      for (const completion of workflowCompletions) {
        if (
          completion.repositoryId !== repositoryId ||
          completion.workflowPath !== workflowPath ||
          completion.headSha !== headSha
        ) {
          continue
        }
        if (!found || completion.startedAt > found.startedAt) found = completion
      }
      return found
    },

    async workflowPathFor(runId) {
      return deployWorkflows.get(runId) ?? null
    },
    async markRunSucceeded(runId, merged) {
      const expected = publishedHeads.get(runId)
      if (
        runStatuses.get(runId) === 'aborted' ||
        !expected ||
        !mergedHeadMatches(runId, expected, merged)
      ) {
        return false
      }
      if (runStatuses.get(runId) === 'succeeded') return true
      runStatuses.set(runId, 'succeeded')
      return true
    },
    async recordAudit(runId, eventType, payload = {}) {
      audits.push({ runId, eventType })
      const merge: readonly string[] = MERGE_EVENTS
      if (runId !== null && merge.includes(eventType)) {
        const named = typeof payload.mergedAt === 'string' ? new Date(payload.mergedAt) : null
        if (named && !Number.isNaN(named.getTime())) mergedAtByRun.set(runId, named)
        else if (!mergedAtByRun.has(runId)) mergedAtByRun.set(runId, new Date())
        if (typeof payload.mergeCommitSha === 'string' && payload.mergeCommitSha.length > 0) {
          mergeCommitByRun.set(runId, payload.mergeCommitSha)
        }
      }
      if (
        runId !== null &&
        (eventType === 'run.deploy_recovered' || eventType === 'run.deploy_failed') &&
        typeof payload.startedAt === 'string'
      ) {
        const started = new Date(payload.startedAt)
        if (!Number.isNaN(started.getTime())) deployStartedAtByRun.set(runId, started)
      }
    },
  }
  return store
}
