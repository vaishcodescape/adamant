import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'
import { eq, inArray } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { installErrorHandlers } from '../../server/api/errors.ts'
import {
  DATABASE_UNAVAILABLE,
  isDatabaseUnavailable,
  redactDatabaseError,
} from '../../server/api/services/databaseErrors.ts'
import {
  isTransientInfrastructureError,
  publicRunReason,
} from '../../server/agent/public-errors.ts'
import {
  createDb,
  githubInstallations,
  repositories,
  runs,
  type Db,
} from '../../server/db/client.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { startHeartbeat } from '../../server/worker/heartbeat.ts'
import {
  acquireLease,
  assertActiveLease,
  FencedWorkerError,
  reclaimExpiredLeases,
  renewLease,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'

describe('E7 US-07 — PostgreSQL Outage Classification & Bounded Recovery', () => {
  it('classifies transient Postgres outages accurately vs non-transient SQL errors and redacts parameters', () => {
    for (const code of ['57P01', '57P02', '57P03', '53300', '08001', '08006', 'ECONNREFUSED']) {
      const driverErr = Object.assign(new Error(`db err ${code}`), { code, severity: 'FATAL' })
      const drizzleErr = Object.assign(new Error('Failed query'), {
        cause: driverErr,
        params: ['ghp_1234567890abcdef123456'],
      })
      assert.equal(isDatabaseUnavailable(drizzleErr), true)
      assert.equal(isTransientInfrastructureError(driverErr), true)
      assert.equal(
        publicRunReason(driverErr),
        code === 'ECONNREFUSED'
          ? 'A service this heal needs could not be reached. The heal will try again.'
          : "Adamant's database was unavailable. The heal will try again.",
      )
      const redacted = redactDatabaseError(drizzleErr) as Error
      assert.equal(redacted.message.includes('ghp_1234567890abcdef123456'), false)
    }

    const agg = new AggregateError([Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })])
    assert.equal(isDatabaseUnavailable(agg), true)
    assert.equal(isDatabaseUnavailable(new Error('Connection terminated unexpectedly')), true)

    // Constraint / schema / syntax errors are NOT classified as temporary outages
    const uniqueErr = Object.assign(new Error('duplicate key'), {
      code: '23505',
      detail: 'Key (id)=(abc) already exists.',
      severity: 'ERROR',
    })
    assert.equal(isDatabaseUnavailable(uniqueErr), false)
    const redactedUnique = redactDatabaseError(uniqueErr) as Error
    assert.equal(redactedUnique.message.includes('abc'), false)
  })

  it('answers 503 Retry-After during temporary Postgres outage and recovers 200 cleanly afterwards', async () => {
    const injector = createTestFaultInjector([
      {
        checkpoint: 'db.query',
        operation: 'list_runs',
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () =>
            Object.assign(new Error('Failed query'), {
              cause: Object.assign(new Error('the database system is starting up'), {
                code: '57P03',
                severity: 'FATAL',
              }),
            }),
        },
      },
      {
        checkpoint: 'db.query',
        operation: 'bad_sql',
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => Object.assign(new Error('relation does not exist'), { code: '42P01' }),
        },
      },
    ])

    const app = new Hono()
    installErrorHandlers(app)
    app.get('/runs', async (c) => {
      await injector.check('db.query', { operation: 'list_runs' })
      return c.json({ runs: [] }, 200)
    })
    app.get('/bug', async (c) => {
      await injector.check('db.query', { operation: 'bad_sql' })
      return c.json({ ok: true }, 200)
    })

    // 1. Temporary Postgres startup error -> 503 with Retry-After header
    const outageRes = await app.request('/runs')
    assert.equal(outageRes.status, 503)
    assert.equal(outageRes.headers.get('Retry-After'), '5')
    assert.equal(((await outageRes.json()) as { error?: string }).error, DATABASE_UNAVAILABLE)

    // 2. Non-transient SQL error -> 500 internal error (never classified as 503)
    const bugRes = await app.request('/bug')
    assert.equal(bugRes.status, 500)
    assert.equal(((await bugRes.json()) as { code?: string }).code, 'internal')

    // 3. Recovery after outage clears -> 200 OK deterministically
    const okRes = await app.request('/runs')
    assert.equal(okRes.status, 200)
  })

  it('bounds heartbeat retries across transient DB outages and recovers or fences deterministically', async () => {
    const runId = '00000000-0000-4000-8000-000000000707'
    const lease: WorkerLeaseContext = {
      runId,
      workerId: 'w-pg-1',
      leaseToken: randomUUID(),
      leaseGeneration: 1,
      leasedUntil: new Date('2026-11-30T10:02:00.000Z'),
    }

    // Scenario A: 2 transient DB failures followed by recovery before maxFailureWindowMs
    let clockMs = Date.parse('2026-11-30T10:00:00.000Z')
    const sleeps: number[] = []
    let callCount = 0
    const recoveringInjector = createTestFaultInjector([
      {
        checkpoint: 'worker.heartbeat.renew',
        runId,
        trigger: { kind: 'every_up_to', maxFires: 2 },
        action: {
          kind: 'throw',
          error: () => Object.assign(new Error('pg restarting'), { code: '57P03' }),
        },
      },
    ])
    const recoveringDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              callCount += 1
              await recoveringInjector.check('worker.heartbeat.renew', { runId })
              return [{ id: runId }]
            },
          }),
        }),
      }),
    } as unknown as Db

    const abortA = new AbortController()
    const hbA = startHeartbeat(recoveringDb, lease, abortA, {
      intervalMs: 60_000,
      maxFailureWindowMs: 90_000,
      retryDelaysMs: [2_000, 4_000, 8_000],
      now: () => new Date(clockMs),
      sleep: async (ms) => {
        sleeps.push(ms)
        clockMs += ms
      },
    })
    assert.equal(await hbA.renewOnce(), true)
    await hbA.stop()
    assert.equal(abortA.signal.aborted, false)
    assert.equal(callCount, 3)
    assert.deepEqual(sleeps, [2_000, 4_000])

    // Scenario B: Prolonged Postgres outage exceeds maxFailureWindowMs -> fenced deterministically
    let clockB = Date.parse('2026-11-30T10:00:00.000Z')
    let callsB = 0
    const downDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              callsB += 1
              throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' })
            },
          }),
        }),
      }),
    } as unknown as Db
    const abortB = new AbortController()
    const hbB = startHeartbeat(downDb, lease, abortB, {
      intervalMs: 60_000,
      maxFailureWindowMs: 10_000,
      retryDelaysMs: [4_000, 4_000, 4_000],
      now: () => new Date(clockB),
      sleep: async (ms) => {
        clockB += ms
      },
    })
    assert.equal(await hbB.renewOnce(), false)
    await hbB.stop()
    assert.equal(abortB.signal.aborted, true)
    assert.ok(abortB.signal.reason instanceof FencedWorkerError)
    assert.equal(callsB, 4) // initial + 3 bounded retries before 12_000 >= 10_000
  })
})

const testDbUrl = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'E7 US-07 — Live PostgreSQL Outage & Recovery Integration (CI / Live DB)',
  { skip: testDbUrl ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  () => {
    let database: Db | undefined
    const installationIds: string[] = []
    const repositoryIds: string[] = []
    const runIds: string[] = []
    const db = () => {
      if (!database) throw new Error('Database not initialized')
      return database
    }

    before(async () => {
      database = createDb(testDbUrl ?? '')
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

    it('preserves row consistency on transaction failure and classifies unreachable/closed pool as outage', async () => {
      const [installation] = await db()
        .insert(githubInstallations)
        .values({
          githubInstallationId: randomInt(1, 2 ** 47),
          accountLogin: `e7-pg-${randomUUID().slice(0, 8)}`,
          accountGithubId: randomInt(1, 2 ** 31),
          accountType: 'User',
        })
        .returning({ id: githubInstallations.id })
      assert.ok(installation)
      installationIds.push(installation.id)

      const [repo] = await db()
        .insert(repositories)
        .values({
          installationId: installation.id,
          githubRepoId: randomInt(1, 2 ** 31),
          owner: 'e7-org',
          name: `repo-${randomUUID().slice(0, 8)}`,
        })
        .returning({ id: repositories.id })
      assert.ok(repo)
      repositoryIds.push(repo.id)

      const runId = randomUUID()
      runIds.push(runId)
      await db()
        .insert(runs)
        .values({
          id: runId,
          repositoryId: repo.id,
          sourceSha: 'a'.repeat(40),
          targetBranch: `adamant/${runId}`,
          idempotencyKey: `e7:pg:${runId}`,
          status: 'queued',
          execution: 'worker',
        })

      const lease = await acquireLease(db(), runId, 'w-live-pg', { ttlMs: 1_000 })
      assert.ok(lease)
      await assertActiveLease(db(), lease)

      // Transaction fault rolls back cleanly without losing lease state
      await assert.rejects(
        () =>
          db().transaction(async (tx) => {
            await tx.update(runs).set({ recoveryCount: 99 }).where(eq(runs.id, runId))
            throw Object.assign(new Error('admin shutdown'), { code: '57P01', severity: 'FATAL' })
          }),
        /admin shutdown/,
      )
      const [afterRollback] = await db()
        .select({ recoveryCount: runs.recoveryCount, status: runs.status })
        .from(runs)
        .where(eq(runs.id, runId))
      assert.equal(afterRollback?.recoveryCount, 0)
      assert.equal(afterRollback?.status, 'running')

      // Recover after simulated lease expiry
      const future = new Date(Date.now() + 60_000)
      const reclaim = await reclaimExpiredLeases(db(), {
        now: future,
        enqueueJob: async () => {},
      })
      assert.ok(reclaim.reclaimed.includes(runId))
      assert.equal(await renewLease(db(), lease), false)

      // Separate scratch pool closed mid-flight reports as database unavailable cleanly
      const ephemeralDb = createDb(testDbUrl ?? '')
      await ephemeralDb.$client.end()
      await assert.rejects(
        () => ephemeralDb.select({ id: runs.id }).from(runs).limit(1),
        (err: unknown) => isDatabaseUnavailable(err),
      )
    })
  },
)
