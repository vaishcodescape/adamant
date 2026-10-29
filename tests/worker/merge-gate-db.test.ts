import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { inArray } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import {
  createDb,
  githubInstallations,
  repositories,
  runs,
  type Db,
} from '../../server/db/client.ts'
import { createPostgresRecorder } from '../../server/worker/recorder.ts'

/**
 * The SQL half of the merge gate. Runs only when ADAMANT_TEST_DATABASE_URL
 * names a scratch database, which it migrates and writes to. Its rows are
 * deleted afterwards, but never point it at a database whose data matters.
 */
const url = process.env.ADAMANT_TEST_DATABASE_URL

const HEAD_SHA = 'ab12'.repeat(10)

describe(
  'merge gate on Postgres',
  { skip: url ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  () => {
    let database: Db | undefined
    const installationIds: string[] = []
    const repositoryIds: string[] = []
    const runIds: string[] = []
    const db = () => {
      if (!database) throw new Error('The database is not open')
      return database
    }

    before(async () => {
      database = createDb(url ?? '')
      await migrate(database, {
        migrationsFolder: path.resolve(import.meta.dirname, '../../server/db/drizzle'),
      })
    })

    after(async () => {
      if (!database) return
      // Runs take their publications with them; repositories restrict deleting a
      // run's repository, so the order matters.
      if (runIds.length > 0) await database.delete(runs).where(inArray(runs.id, runIds))
      if (repositoryIds.length > 0) {
        await database.delete(repositories).where(inArray(repositories.id, repositoryIds))
      }
      if (installationIds.length > 0) {
        await database
          .delete(githubInstallations)
          .where(inArray(githubInstallations.id, installationIds))
      }
      await database.$client.end()
    })

    async function addRun(account: { type: 'User' | 'Organization'; githubId: number }) {
      const [installation] = await db()
        .insert(githubInstallations)
        .values({
          githubInstallationId: randomInt(1, 2 ** 47),
          accountLogin: `acct-${account.githubId}`,
          accountGithubId: account.githubId,
          accountType: account.type,
        })
        .returning({ id: githubInstallations.id })
      if (!installation) throw new Error('No installation was created')
      installationIds.push(installation.id)

      const [repository] = await db()
        .insert(repositories)
        .values({
          installationId: installation.id,
          githubRepoId: randomInt(1, 2 ** 47),
          owner: `acct-${account.githubId}`,
          name: 'eval',
        })
        .returning({ id: repositories.id })
      if (!repository) throw new Error('No repository was created')
      repositoryIds.push(repository.id)

      const [run] = await db()
        .insert(runs)
        .values({
          repositoryId: repository.id,
          sourceSha: 'deadbeef',
          targetBranch: 'adamant/pending',
          status: 'running',
        })
        .returning({ id: runs.id })
      if (!run) throw new Error('No run was created')
      runIds.push(run.id)

      return { runId: run.id, repositoryId: repository.id, installationId: installation.id }
    }

    it('stores the pushed head commit with the PR and reads it back for the merge', async () => {
      const run = await addRun({ type: 'User', githubId: randomInt(1, 2 ** 47) })
      const recorder = createPostgresRecorder(db(), run)

      assert.equal(await recorder.publishedHeadSha(), null)
      await recorder.prPublication({
        prNumber: 7,
        prUrl: 'https://github.com/acme/eval/pull/7',
        baseSha: 'deadbeef',
        candidateHash: 'hash',
        headSha: HEAD_SHA,
      })

      assert.equal(await recorder.publishedPrNumber(), 7)
      assert.equal(await recorder.publishedHeadSha(), HEAD_SHA)
    })
  },
)
