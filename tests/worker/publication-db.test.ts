import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { eq, inArray } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import {
  createDb,
  githubInstallations,
  repositories,
  runs,
  sandboxResults,
  approvals,
  hitlDecisions,
  users,
  prPublications,
  type Db,
} from '../../server/db/client.ts'
import { createPostgresRecorder, PublicationConflictError } from '../../server/worker/recorder.ts'
import {
  replacePublishedCandidate,
  FencedWorkerError,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'

/**
 * FINDING-US08-16: Live PostgreSQL integration verification for publication SQL.
 * Runs against a genuine PostgreSQL instance when ADAMANT_TEST_DATABASE_URL is set.
 */
const url = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'publication SQL on Postgres (FINDING-US08-16)',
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

    async function setupRepoAndRun(execution = 'worker'): Promise<{
      repositoryId: string
      runId: string
      leaseContext: WorkerLeaseContext
    }> {
      const accountId = randomInt(1_000_000, 9_999_999)
      const [installation] = await db()
        .insert(githubInstallations)
        .values({
          githubInstallationId: accountId,
          accountType: 'User',
          accountLogin: `user-${accountId}`,
          accountGithubId: accountId,
        })
        .returning()
      assert.ok(installation)
      installationIds.push(installation.id)

      const [repo] = await db()
        .insert(repositories)
        .values({
          installationId: installation.id,
          githubRepoId: randomInt(1_000_000, 9_999_999),
          owner: `org-${accountId}`,
          name: 'repo',
          defaultBranch: 'main',
        })
        .returning()
      assert.ok(repo)
      repositoryIds.push(repo.id)

      const leaseToken = '00000000-0000-0000-0000-000000000001'
      const workerId = 'worker-1'
      const leasedUntil = new Date(Date.now() + 120_000)

      const [run] = await db()
        .insert(runs)
        .values({
          repositoryId: repo.id,
          sourceSha: '1111111111111111111111111111111111111111',
          targetBranch: 'main',
          status: 'running',
          execution,
          version: 1,
          leaseOwner: workerId,
          leaseToken,
          leaseGeneration: 1,
          leasedUntil,
          heartbeatAt: new Date(),
        })
        .returning()
      assert.ok(run)
      runIds.push(run.id)

      const leaseContext: WorkerLeaseContext = {
        runId: run.id,
        workerId,
        leaseToken,
        leaseGeneration: 1,
        leasedUntil,
      }

      return {
        repositoryId: repo.id,
        runId: run.id,
        leaseContext,
      }
    }

    it('executes genuine initial publication insert on PostgreSQL', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()
      const recorder = createPostgresRecorder(db(), {
        runId,
        repositoryId,
        execution: 'worker',
        lease: leaseContext,
      })

      await recorder.prPublication({
        prNumber: 42,
        prUrl: 'https://github.com/org/repo/pull/42',
        baseSha: 'base-sha-1',
        candidateHash: 'cand-hash-1',
        headSha: 'head-sha-1',
      })

      const [pub] = await db().select().from(prPublications).where(eq(prPublications.runId, runId))
      assert.ok(pub)
      assert.equal(pub.githubPrNumber, 42)
      assert.equal(pub.headSha, 'head-sha-1')
    })

    it('executes idempotent same-publication update on PostgreSQL', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()
      const recorder = createPostgresRecorder(db(), {
        runId,
        repositoryId,
        execution: 'worker',
        lease: leaseContext,
      })

      await recorder.prPublication({
        prNumber: 43,
        prUrl: 'https://github.com/org/repo/pull/43',
        baseSha: 'base-sha-1',
        candidateHash: 'cand-hash-1',
        headSha: 'head-sha-1',
      })

      // Repeat with same data
      await recorder.prPublication({
        prNumber: 43,
        prUrl: 'https://github.com/org/repo/pull/43',
        baseSha: 'base-sha-1',
        candidateHash: 'cand-hash-1',
        headSha: 'head-sha-1',
      })

      const [pub] = await db().select().from(prPublications).where(eq(prPublications.runId, runId))
      assert.equal(pub?.githubPrNumber, 43)
    })

    it('rejects candidate mismatch on PostgreSQL with PublicationConflictError', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()
      const recorder = createPostgresRecorder(db(), {
        runId,
        repositoryId,
        execution: 'worker',
        lease: leaseContext,
      })

      await recorder.prPublication({
        prNumber: 44,
        prUrl: 'https://github.com/org/repo/pull/44',
        baseSha: 'base-sha-1',
        candidateHash: 'cand-hash-1',
        headSha: 'head-sha-1',
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 44,
            prUrl: 'https://github.com/org/repo/pull/44',
            baseSha: 'base-sha-1',
            candidateHash: 'conflicting-cand-hash',
            headSha: 'head-sha-1',
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('rejects base SHA mismatch on PostgreSQL with PublicationConflictError', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()
      const recorder = createPostgresRecorder(db(), {
        runId,
        repositoryId,
        execution: 'worker',
        lease: leaseContext,
      })

      await recorder.prPublication({
        prNumber: 45,
        prUrl: 'https://github.com/org/repo/pull/45',
        baseSha: 'base-sha-1',
        candidateHash: 'cand-hash-1',
        headSha: 'head-sha-1',
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 45,
            prUrl: 'https://github.com/org/repo/pull/45',
            baseSha: 'conflicting-base-sha',
            candidateHash: 'cand-hash-1',
            headSha: 'head-sha-1',
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('rejects PR-number mutation on PostgreSQL with PublicationConflictError (FINDING-US08-09)', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()
      const recorder = createPostgresRecorder(db(), {
        runId,
        repositoryId,
        execution: 'worker',
        lease: leaseContext,
      })

      await recorder.prPublication({
        prNumber: 46,
        prUrl: 'https://github.com/org/repo/pull/46',
        baseSha: 'base-sha-1',
        candidateHash: 'cand-hash-1',
        headSha: 'head-sha-1',
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 999, // Conflicting PR number!
            prUrl: 'https://github.com/org/repo/pull/999',
            baseSha: 'base-sha-1',
            candidateHash: 'cand-hash-1',
            headSha: 'head-sha-1',
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('rejects head SHA null downgrade on PostgreSQL with PublicationConflictError', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()
      const recorder = createPostgresRecorder(db(), {
        runId,
        repositoryId,
        execution: 'worker',
        lease: leaseContext,
      })

      await recorder.prPublication({
        prNumber: 47,
        prUrl: 'https://github.com/org/repo/pull/47',
        baseSha: 'base-sha-1',
        candidateHash: 'cand-hash-1',
        headSha: 'non-null-head-sha',
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 47,
            prUrl: 'https://github.com/org/repo/pull/47',
            baseSha: 'base-sha-1',
            candidateHash: 'cand-hash-1',
            headSha: null as unknown as string, // Downgrade to null!
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('rolls back transaction on PostgreSQL when lease validation fails', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()
      const staleLease: WorkerLeaseContext = {
        ...leaseContext,
        workerId: 'stale-worker-99',
      }

      const recorder = createPostgresRecorder(db(), {
        runId,
        repositoryId,
        execution: 'worker',
        lease: staleLease,
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 48,
            prUrl: 'https://github.com/org/repo/pull/48',
            baseSha: 'base-sha-1',
            candidateHash: 'cand-hash-1',
            headSha: 'head-sha-1',
          })
        },
        (err) => {
          assert.ok(err instanceof FencedWorkerError)
          return true
        },
      )

      // Verify transaction rolled back: no publication was inserted!
      const pubs = await db().select().from(prPublications).where(eq(prPublications.runId, runId))
      assert.equal(pubs.length, 0)
    })

    it('executes replacePublishedCandidate on PostgreSQL with CAS version increment and approval invalidation', async () => {
      const { repositoryId, runId, leaseContext } = await setupRepoAndRun()

      // Insert initial publication
      await db().insert(prPublications).values({
        runId,
        repositoryId,
        githubPrNumber: 49,
        prUrl: 'https://github.com/org/repo/pull/49',
        baseSha: 'base-sha-1',
        candidateHash: 'hash-orig',
        headSha: 'head-orig',
      })

      // Insert passing sandbox result for replacement candidate
      await db()
        .insert(sandboxResults)
        .values({
          runId,
          attemptNumber: 2,
          candidateHash: 'hash-replacement',
          baseSha: 'base-sha-1',
          verdict: 'pass',
          commands: ['npm test'],
          startedAt: new Date(),
        })

      // Insert user, decision, and active approval
      const [user] = await db()
        .insert(users)
        .values({
          username: `user-${runId.slice(0, 8)}`,
        })
        .returning()

      assert.ok(user)
      const [decision] = await db()
        .insert(hitlDecisions)
        .values({
          runId,
          runVersion: 1,
          baseSha: 'base-sha-1',
          candidateHash: 'hash-orig',
          decidedByUserId: user.id,
          action: 'approve',
        })
        .returning()
      assert.ok(decision)

      const [approval] = await db()
        .insert(approvals)
        .values({
          runId,
          runVersion: 1,
          baseSha: 'base-sha-1',
          candidateHash: 'hash-orig',
          decisionId: decision.id,
          status: 'active',
        })
        .returning()
      assert.ok(approval)

      const res = await replacePublishedCandidate(db(), {
        runId,
        repositoryId,
        baseSha: 'base-sha-1',
        newCandidateHash: 'hash-replacement',
        newHeadSha: 'head-replacement',
        prNumber: 49,
        prUrl: 'https://github.com/org/repo/pull/49',
        expectedVersion: 1,
        leaseContext,
      })

      assert.ok(res.id)

      // 1. Verify runs.version incremented to 2
      const [run] = await db().select().from(runs).where(eq(runs.id, runId))
      assert.equal(run?.version, 2)

      // 2. Verify publication updated
      const [pub] = await db().select().from(prPublications).where(eq(prPublications.runId, runId))
      assert.equal(pub?.candidateHash, 'hash-replacement')
      assert.equal(pub?.headSha, 'head-replacement')

      // 3. Verify approval soft-invalidated
      const [appr] = await db().select().from(approvals).where(eq(approvals.id, approval.id))
      assert.equal(appr?.status, 'invalidated')
      assert.equal(appr?.invalidatedReason, 'candidate_changed')
    })
  },
)
