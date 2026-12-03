import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { inArray } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import {
  auditEvents,
  createDb,
  githubInstallations,
  repositories,
  repositoryHealSettings,
  runs,
  type Db,
} from '../../server/db/client.ts'
import { ensureJobQueueSchema } from '../../server/api/services/jobs.ts'
import { createPostgresWebhookStore } from '../../server/api/services/webhookStore.ts'

/** Skips cleanly when `ADAMANT_TEST_DATABASE_URL` is unset (e.g. local Windows dev). */
const url = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'daily heal limit on Postgres',
  { skip: url ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  () => {
    let database: Db | undefined
    const installationIds: string[] = []
    const repositoryIds: string[] = []

    before(async () => {
      database = createDb(url ?? '')
      await migrate(database, {
        migrationsFolder: path.resolve(import.meta.dirname, '../../server/db/drizzle'),
      })
      await ensureJobQueueSchema(url ?? '')
    })

    after(async () => {
      if (!database) return
      if (repositoryIds.length > 0) {
        await database.delete(runs).where(inArray(runs.repositoryId, repositoryIds))
        await database.delete(repositories).where(inArray(repositories.id, repositoryIds))
      }
      if (installationIds.length > 0) {
        await database
          .delete(githubInstallations)
          .where(inArray(githubInstallations.id, installationIds))
      }
      await database.$client.end()
    })

    it('counts only heals that reached a repair, or are still under way', async () => {
      const db = database
      assert.ok(db)
      const [installation] = await db
        .insert(githubInstallations)
        .values({
          githubInstallationId: randomInt(10_000_000, 89_999_999),
          accountType: 'User',
          accountLogin: `limit-${randomInt(1, 1_000_000)}`,
        })
        .returning()
      assert.ok(installation)
      installationIds.push(installation.id)
      const [repo] = await db
        .insert(repositories)
        .values({
          installationId: installation.id,
          githubRepoId: randomInt(10_000_000, 89_999_999),
          owner: 'limit-owner',
          name: 'limit-repo',
          defaultBranch: 'main',
        })
        .returning()
      assert.ok(repo)
      repositoryIds.push(repo.id)
      await db
        .insert(repositoryHealSettings)
        .values({ repositoryId: repo.id, automatic: true, maxHealsPerDay: 3 })

      // Four heals in the last day. Two stopped before asking a model anything (a deploy step
      // that needs secrets; a failure that did not reproduce): they must not count.
      const heal = async (status: string, patched: boolean) => {
        const id = randomUUID()
        await db.insert(runs).values({
          id,
          repositoryId: repo.id,
          sourceSha: 'a'.repeat(40),
          targetBranch: 'main',
          idempotencyKey: `limit:${id}`,
          status,
        } as typeof runs.$inferInsert)
        if (patched) {
          await db
            .insert(auditEvents)
            .values({ runId: id, eventType: 'run.patching', payload: { stage: 'patch' } })
        }
      }
      await heal('failed', false)
      await heal('report_only', false)
      await heal('failed', true)
      await heal('running', false)

      const queued = await createPostgresWebhookStore(db).createQueuedRun({
        runId: randomUUID(),
        repositoryId: repo.id,
        sourceSha: 'b'.repeat(40),
        idempotencyKey: `limit:${randomUUID()}`,
      })
      assert.ok(queued, 'two of the four count, so a third heal is still allowed')

      // The fifth now counts as well: 3 of 3 are used.
      const refused = await createPostgresWebhookStore(db).createQueuedRun({
        runId: randomUUID(),
        repositoryId: repo.id,
        sourceSha: 'c'.repeat(40),
        idempotencyKey: `limit:${randomUUID()}`,
      })
      assert.equal(refused, null)
    })
  },
)
