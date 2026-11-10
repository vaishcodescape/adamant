import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  auditEvents,
  githubInstallations,
  prPublications,
  repositories,
  runs,
  webhookDeliveries,
  type Db,
} from '../../db/client.ts'
import { enqueueGraphStep } from './jobs.ts'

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
}

export interface WebhookStore {
  transaction<T>(callback: (store: WebhookStore) => Promise<T>): Promise<T>
  upsertInstallation(input: InstallationInput): Promise<string>
  upsertRepository(input: RepositoryInput): Promise<string>
  setInstallationSuspended(githubInstallationId: number, suspended: boolean): Promise<void>
  /** The App was uninstalled: suspended for good, every repository removed. */
  removeInstallation(githubInstallationId: number): Promise<void>
  removeRepositories(githubRepoIds: readonly number[]): Promise<void>
  /** False when this delivery id was already stored. */
  recordDelivery(input: DeliveryInput): Promise<boolean>
  markDeliveryProcessed(deliveryId: string, status: 'processed' | 'ignored'): Promise<void>
  /** Null when an identical idempotency key already created a run. */
  createQueuedRun(input: QueuedRunInput): Promise<string | null>
  findRunByPullRequest(repositoryId: string, prNumber: number): Promise<string | null>
  /** Idempotent. A merge of our PR confirms the run; it does not start another. */
  markRunSucceeded(runId: string): Promise<void>
  recordAudit(
    runId: string | null,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<void>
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
            removedAt: null,
            updatedAt: new Date(),
          },
        })
        .returning({ id: repositories.id })

      const id = rows[0]?.id
      if (!id) throw new Error('Could not upsert the repository')
      return id
    },

    async setInstallationSuspended(githubInstallationId, suspended) {
      await db
        .update(githubInstallations)
        .set({ suspendedAt: suspended ? new Date() : null, updatedAt: new Date() })
        .where(eq(githubInstallations.githubInstallationId, githubInstallationId))
    },

    async removeInstallation(githubInstallationId) {
      const now = new Date()
      const rows = await db
        .update(githubInstallations)
        .set({ suspendedAt: now, updatedAt: now })
        .where(eq(githubInstallations.githubInstallationId, githubInstallationId))
        .returning({ id: githubInstallations.id })
      const id = rows[0]?.id
      if (!id) return
      await db
        .update(repositories)
        .set({ removedAt: now, updatedAt: now })
        .where(eq(repositories.installationId, id))
    },

    async removeRepositories(githubRepoIds) {
      if (githubRepoIds.length === 0) return
      const now = new Date()
      await db
        .update(repositories)
        .set({ removedAt: now, updatedAt: now })
        .where(inArray(repositories.githubRepoId, [...githubRepoIds]))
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
        const rows = await tx
          .insert(runs)
          .values({
            id: input.runId,
            repositoryId: input.repositoryId,
            sourceSha: input.sourceSha,
            targetBranch: `adamant/${input.runId}`,
            idempotencyKey: input.idempotencyKey,
            status: 'queued',
          })
          .onConflictDoNothing()
          .returning({ id: runs.id })

        const runId = rows[0]?.id
        if (!runId) return null
        await enqueueGraphStep(tx, runId, input.repositoryId)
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

    async markRunSucceeded(runId) {
      await db
        .update(runs)
        .set({
          status: 'succeeded',
          updatedAt: new Date(),
          version: sql`${runs.version} + 1`,
        })
        .where(eq(runs.id, runId))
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
  readonly runStatuses: Map<string, string>
  readonly boundRepoIds: number[]
  /** Every upsert as it was asked for, so a test can see what a payload said. */
  readonly boundRepositories: RepositoryInput[]
  readonly boundInstallations: InstallationInput[]
  readonly suspendedInstallations: Set<number>
  readonly removedInstallations: number[]
  readonly removedRepoIds: number[]
}

export function createMemoryWebhookStore(): MemoryWebhookStore {
  const deliveries = new Map<string, DeliveryInput>()
  const queuedRuns: QueuedRunInput[] = []
  const enqueuedRuns: string[] = []
  const audits: { runId: string | null; eventType: string }[] = []
  const publishedPrs = new Map<string, string>()
  const runStatuses = new Map<string, string>()
  const boundRepoIds: number[] = []
  const boundRepositories: RepositoryInput[] = []
  const boundInstallations: InstallationInput[] = []
  const suspendedInstallations = new Set<number>()
  const removedInstallations: number[] = []
  const removedRepoIds: number[] = []
  const installations = new Map<number, string>()
  const repos = new Map<number, string>()
  const idempotencyKeys = new Set<string>()

  const store: MemoryWebhookStore = {
    deliveries,
    queuedRuns,
    enqueuedRuns,
    audits,
    publishedPrs,
    runStatuses,
    boundRepoIds,
    boundRepositories,
    boundInstallations,
    suspendedInstallations,
    removedInstallations,
    removedRepoIds,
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
    async setInstallationSuspended(githubInstallationId, suspended) {
      if (suspended) suspendedInstallations.add(githubInstallationId)
      else suspendedInstallations.delete(githubInstallationId)
    },
    async removeInstallation(githubInstallationId) {
      removedInstallations.push(githubInstallationId)
    },
    async removeRepositories(githubRepoIds) {
      removedRepoIds.push(...githubRepoIds)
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
      return input.runId
    },
    async findRunByPullRequest(repositoryId, prNumber) {
      return publishedPrs.get(`${repositoryId}#${prNumber}`) ?? null
    },
    async markRunSucceeded(runId) {
      runStatuses.set(runId, 'succeeded')
    },
    async recordAudit(runId, eventType) {
      audits.push({ runId, eventType })
    },
  }
  return store
}
