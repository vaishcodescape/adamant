import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres'
import { eq, inArray, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import {
  findInstalledRepository,
  listInstalledRepositories,
} from '../../server/api/services/repositoryLookup.ts'
import {
  createPostgresRunApiStore,
  UnknownRepositoryError,
} from '../../server/api/services/runStore.ts'
import { createPostgresWebhookStore } from '../../server/api/services/webhookStore.ts'
import {
  auditEvents,
  createDb,
  githubInstallations,
  patchAttempts,
  repositories,
  runs,
  userRepositoryAccess,
  users,
  webhookDeliveries,
  type Db,
} from '../../server/db/client.ts'
import { purgeExpiredData } from '../../server/worker/retention.ts'
import { createPostgresSyncStore } from '../../server/worker/sync.ts'

/** Runs only against a scratch database, named by ADAMANT_TEST_DATABASE_URL. */
const url = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'installation lifecycle and retention on Postgres',
  { skip: url ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  () => {
    let database: Db | undefined
    const db = () => {
      if (!database) throw new Error('The database is not open')
      return database
    }
    const viewer = randomUUID()
    const installationIds: string[] = []
    const repositoryIds: string[] = []
    const webhooks = () => createPostgresWebhookStore(db())

    before(async () => {
      database = createDb(url ?? '')
      await migrate(database, {
        migrationsFolder: path.resolve(import.meta.dirname, '../../server/db/drizzle'),
      })
      await database.insert(users).values({ id: viewer, username: `viewer-${viewer}` })
    })

    after(async () => {
      await db().delete(runs).where(inArray(runs.repositoryId, repositoryIds))
      await db().delete(repositories).where(inArray(repositories.id, repositoryIds))
      await db().delete(githubInstallations).where(inArray(githubInstallations.id, installationIds))
      await db().delete(users).where(eq(users.id, viewer))
      await db().$client.end()
    })

    const installed = async () => {
      const githubInstallationId = randomInt(1, 2 ** 40)
      const installationId = await webhooks().upsertInstallation({
        githubInstallationId,
        accountLogin: 'acme',
        accountType: 'Organization',
      })
      installationIds.push(installationId)
      const githubRepoId = randomInt(1, 2 ** 40)
      const name = `repo-${githubRepoId}`
      const repositoryId = await webhooks().upsertRepository({
        installationId,
        githubRepoId,
        owner: 'acme',
        name,
        defaultBranch: 'main',
      })
      repositoryIds.push(repositoryId)
      await db().insert(userRepositoryAccess).values({ userId: viewer, githubRepoId })
      return { githubInstallationId, installationId, githubRepoId, repositoryId, name }
    }
    const visible = async (name: string) => ({
      found: (await findInstalledRepository(db(), viewer, 'acme', name)) !== null,
      listed: (await listInstalledRepositories(db(), viewer)).some((repo) => repo.name === name),
    })
    const hidden = { found: false, listed: false }
    const shown = { found: true, listed: true }

    it('hides a repository taken off the installation, until it comes back', async () => {
      const repo = await installed()
      assert.deepEqual(await visible(repo.name), shown)

      await webhooks().removeRepositories([repo.githubRepoId])
      assert.deepEqual(await visible(repo.name), hidden)

      await webhooks().upsertRepository({
        installationId: repo.installationId,
        githubRepoId: repo.githubRepoId,
        owner: 'acme',
        name: repo.name,
        defaultBranch: null,
      })
      assert.deepEqual(await visible(repo.name), shown)
    })

    it('hides every repository of a suspended installation, and restores them', async () => {
      const repo = await installed()
      await webhooks().setInstallationSuspended(repo.githubInstallationId, true)
      assert.deepEqual(await visible(repo.name), hidden)

      await webhooks().setInstallationSuspended(repo.githubInstallationId, false)
      assert.deepEqual(await visible(repo.name), shown)
    })

    it('keeps the rows of an uninstall, with history intact, but hides them', async () => {
      const repo = await installed()
      await webhooks().removeInstallation(repo.githubInstallationId)

      assert.deepEqual(await visible(repo.name), hidden)
      const [row] = await db()
        .select({ removedAt: repositories.removedAt })
        .from(repositories)
        .where(eq(repositories.id, repo.repositoryId))
      assert.ok(row?.removedAt)
    })

    it('refuses to start a run on a repository the App lost', async () => {
      const repo = await installed()
      await webhooks().removeRepositories([repo.githubRepoId])
      await assert.rejects(
        createPostgresRunApiStore(db()).create({
          repositoryId: repo.repositoryId,
          sourceSha: 'a'.repeat(40),
          idempotencyKey: randomUUID(),
          userId: viewer,
        }),
        UnknownRepositoryError,
      )
    })

    it('catches a missed uninstall and removal in the sync', async () => {
      const keep = await installed()
      const dropped = await installed()
      const uninstalled = await installed()
      const store = createPostgresSyncStore(db(), webhooks())
      const all = await db()
        .select({ id: githubInstallations.githubInstallationId })
        .from(githubInstallations)

      await store.reconcileInstallations({
        seen: all.map((row) => row.id).filter((id) => id !== uninstalled.githubInstallationId),
        suspended: [],
        complete: [
          { githubInstallationId: keep.githubInstallationId, githubRepoIds: [keep.githubRepoId] },
          { githubInstallationId: dropped.githubInstallationId, githubRepoIds: [] },
        ],
      })

      assert.deepEqual(await visible(keep.name), shown)
      assert.deepEqual(await visible(dropped.name), hidden)
      assert.deepEqual(await visible(uninstalled.name), hidden)
    })

    it('removes nothing when GitHub lists no installations at all', async () => {
      const repo = await installed()
      await createPostgresSyncStore(db(), webhooks()).reconcileInstallations({
        seen: [],
        suspended: [],
        complete: [],
      })
      assert.deepEqual(await visible(repo.name), shown)
    })

    it('deletes expired history and checkpoints, and keeps recent or active ones', async () => {
      const saver = new PostgresSaver(db().$client)
      await saver.setup()
      const repo = await installed()
      const old = new Date(Date.now() - 100 * 24 * 60 * 60_000)
      const newRun = async (status: string, updatedAt: Date) => {
        const id = randomUUID()
        await db()
          .insert(runs)
          .values({
            id,
            repositoryId: repo.repositoryId,
            sourceSha: 'a'.repeat(40),
            targetBranch: `adamant/${id}`,
            status,
            updatedAt,
          })
        await db().execute(sql`
          insert into checkpoints (thread_id, checkpoint_ns, checkpoint_id, checkpoint, metadata)
          values (${id}, '', ${randomUUID()}, '{}'::jsonb, '{}'::jsonb)`)
        return id
      }
      const finished = await newRun('failed', old)
      const waiting = await newRun('awaiting_hitl', old)
      const recent = await newRun('failed', new Date())

      const [oldAudit] = await db()
        .insert(auditEvents)
        .values({ runId: finished, eventType: 'run.old', createdAt: old })
        .returning({ id: auditEvents.id })
      const [newAudit] = await db()
        .insert(auditEvents)
        .values({ runId: recent, eventType: 'run.new' })
        .returning({ id: auditEvents.id })
      const [oldPatch] = await db()
        .insert(patchAttempts)
        .values({
          runId: finished,
          attemptNumber: 1,
          candidateHash: 'h',
          outcome: 'failed_validation',
          patchDiff: 'private code',
          startedAt: old,
        })
        .returning({ id: patchAttempts.id })
      const deliveryId = randomUUID()
      await db()
        .insert(webhookDeliveries)
        .values({ githubDeliveryId: deliveryId, eventType: 'push', receivedAt: old })

      const deleted = await purgeExpiredData(db(), 90)

      assert.ok((deleted.audit_events ?? 0) >= 1)
      const exists = async (table: typeof auditEvents | typeof patchAttempts, id = '') =>
        (await db().select().from(table).where(eq(table.id, id))).length === 1
      assert.equal(await exists(auditEvents, oldAudit?.id), false)
      assert.equal(await exists(auditEvents, newAudit?.id), true)
      assert.equal(await exists(patchAttempts, oldPatch?.id), false)
      const delivery = await db()
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.githubDeliveryId, deliveryId))
      assert.equal(delivery.length, 0)

      const checkpoint = async (id: string) => {
        const result = await db().execute(sql`select 1 from checkpoints where thread_id = ${id}`)
        return (result as unknown as { rows: unknown[] }).rows.length
      }
      assert.equal(await checkpoint(finished), 0)
      assert.equal(await checkpoint(waiting), 1)
      assert.equal(await checkpoint(recent), 1)
      for (const id of [finished, waiting, recent]) {
        await db().execute(sql`delete from checkpoints where thread_id = ${id}`)
      }
    })
  },
)
