import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { eq, inArray } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import {
  createDb,
  githubInstallations,
  repositories,
  runs,
  type Db,
} from '../../server/db/client.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { graphStep } from '../../server/worker/index.ts'
import {
  acquireLease,
  FencedWorkerError,
  reclaimExpiredLeases,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'

const REPO_ID = '00000000-0000-4000-8000-000000000101'
const SHA_A = 'a'.repeat(40)

describe('E7 US-11 — Concurrent Recovery Fencing & Single-Winner Determinism', () => {
  it('ensures only one sweeper reclaims and only one worker acquires the lease across simultaneous attempts', async () => {
    for (let round = 1; round <= 10; round++) {
      const runId = `00000000-0000-4000-8000-${String(round).padStart(12, '0')}`
      const baseMs = Date.now()
      const clock = new Date(baseMs)
      const state = {
        id: runId,
        status: 'running' as 'queued' | 'running' | 'failed',
        kind: 'ci',
        execution: 'worker' as const,
        repositoryId: REPO_ID,
        sourceSha: SHA_A,
        idempotencyKey: `ci:race:${round}`,
        leaseOwner: 'dead-worker' as string | null,
        leaseToken: randomUUID() as string | null,
        leaseGeneration: 1,
        leasedUntil: new Date(baseMs - 5_000) as Date | null,
        heartbeatAt: null as Date | null,
        recoveryCount: 0,
        version: 1,
      }

      let rowLocked = false
      const enqueuedIds: string[] = []
      let serializedChain = Promise.resolve()

      const withTxLock = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = serializedChain.then(fn, fn)
        serializedChain = next.then(
          () => undefined,
          () => undefined,
        )
        return next
      }

      const db = {
        transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
          const tx = {
            select: () => ({
              from: () => ({
                where: () => ({
                  limit: async () => [],
                  orderBy: () => ({ limit: async () => [] }),
                  for: (_mode: string, cfg?: { skipLocked?: boolean }) => ({
                    limit: async () => {
                      if (cfg?.skipLocked && rowLocked) return []
                      const expired =
                        state.status === 'running' &&
                        state.leasedUntil !== null &&
                        state.leasedUntil.getTime() <= clock.getTime()
                      if (!expired) return []
                      rowLocked = true
                      return [
                        {
                          id: state.id,
                          kind: state.kind,
                          repositoryId: state.repositoryId,
                          sourceSha: state.sourceSha,
                          idempotencyKey: state.idempotencyKey,
                          recoveryCount: state.recoveryCount,
                        },
                      ]
                    },
                  }),
                }),
              }),
            }),
            update: () => ({
              set: (values: Record<string, unknown>) => ({
                where: () => {
                  const resPromise = withTxLock(async () => {
                    const isAcquire =
                      values.status === 'running' && typeof values.leaseOwner === 'string'
                    if (isAcquire) {
                      const claimable =
                        state.status === 'queued' ||
                        (state.status === 'running' &&
                          (!state.leasedUntil || state.leasedUntil.getTime() <= clock.getTime()))
                      if (!claimable) return []
                      state.status = 'running'
                      state.leaseOwner = String(values.leaseOwner)
                      state.leaseToken = String(values.leaseToken)
                      state.leaseGeneration += 1
                      state.leasedUntil = values.leasedUntil as Date
                      state.version += 1
                      return [{ id: state.id, leaseGeneration: state.leaseGeneration }]
                    }
                    if (values.status === 'queued') {
                      state.status = 'queued'
                      state.leaseOwner = null
                      state.leaseToken = null
                      state.leasedUntil = null
                      state.recoveryCount = Number(values.recoveryCount)
                      state.version += 1
                      return [{ id: state.id }]
                    }
                    return []
                  })
                  return Object.assign(resPromise, {
                    returning: () => resPromise,
                  })
                },
              }),
            }),
            insert: () => ({
              values: async () => {},
            }),
          }
          try {
            return await cb(tx)
          } finally {
            rowLocked = false
          }
        },
      } as unknown as Db

      // 1. Concurrent reclaim sweeps: strictly ONE reclaimer succeeds, zero duplicate re-enqueues
      const [sweepA, sweepB] = await Promise.all([
        reclaimExpiredLeases(db, {
          now: clock,
          enqueueJob: async (_tx, id) => {
            // Yield microtask to overlap concurrently with sweepB
            await Promise.resolve()
            enqueuedIds.push(id)
          },
        }),
        reclaimExpiredLeases(db, {
          now: clock,
          enqueueJob: async (_tx, id) => {
            await Promise.resolve()
            enqueuedIds.push(id)
          },
        }),
      ])

      const totalReclaimed = sweepA.reclaimed.length + sweepB.reclaimed.length
      assert.equal(totalReclaimed, 1)
      assert.equal(enqueuedIds.length, 1)
      assert.equal(state.status, 'queued')
      assert.equal(state.recoveryCount, 1)

      // 2. Concurrent graphStep workers race acquireLease on the reclaimed queued run: strictly ONE acquires
      const injector = createTestFaultInjector([
        {
          checkpoint: 'worker.lease.acquired',
          runId,
          trigger: { kind: 'every_up_to', maxFires: 2 },
          action: {
            kind: 'throw',
            error: () => new FencedWorkerError('stop after proving claim ownership'),
          },
        },
      ])

      const acquiredBy: string[] = []
      const runRaceWorker = async (workerId: string) => {
        await graphStep(
          { runId },
          { logger: { info: () => {}, warn: () => {} }, job: { attempts: 1, max_attempts: 3 } },
          {
            workerId,
            faultInjector: injector,
            loadRun: async () => ({
              runId,
              baseSha: SHA_A,
              repositoryId: REPO_ID,
              owner: 'octo',
              name: 'repo',
              defaultBranch: 'main',
              installationId: '1',
              kind: 'ci',
              execution: 'worker',
            }),
            markRunning: async () => false,
            acquireLease: async (id, wId): Promise<WorkerLeaseContext | null> => {
              const ctx = await acquireLease(db, id, wId, { now: clock, ttlMs: 60_000 })
              if (ctx) acquiredBy.push(wId)
              return ctx
            },
            createTools: () => ({
              git: {} as GitProvider,
              sandbox: {} as SandboxProvider,
              recorder: createMemoryRecorder(),
            }),
            markFinished: async () => {},
          },
        )
      }

      await Promise.all([runRaceWorker('worker-race-1'), runRaceWorker('worker-race-2')])
      assert.equal(acquiredBy.length, 1)
      assert.equal(state.leaseGeneration, 2)
      assert.equal(injector.summary().fired, 1)
    }
  })
})

const testDbUrl = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'E7 US-11 — Concurrent Recovery on Real PostgreSQL (FOR UPDATE SKIP LOCKED)',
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

    it('permits exactly one worker to reclaim and re-acquire an expired Postgres run under concurrent execution', async () => {
      const [installation] = await db()
        .insert(githubInstallations)
        .values({
          githubInstallationId: randomInt(1, 2 ** 47),
          accountLogin: `e7-race-${randomUUID().slice(0, 8)}`,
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
          owner: 'e7-race',
          name: `repo-${randomUUID().slice(0, 8)}`,
        })
        .returning({ id: repositories.id })
      assert.ok(repo)
      repositoryIds.push(repo.id)

      const runId = randomUUID()
      runIds.push(runId)
      const past = new Date(Date.now() - 60_000)
      await db()
        .insert(runs)
        .values({
          id: runId,
          repositoryId: repo.id,
          sourceSha: SHA_A,
          targetBranch: `adamant/${runId}`,
          idempotencyKey: `e7:race:${runId}`,
          status: 'running',
          execution: 'worker',
          leaseOwner: 'dead-worker',
          leaseToken: randomUUID(),
          leaseGeneration: 1,
          leasedUntil: past,
        })

      const [r1, r2] = await Promise.all([
        reclaimExpiredLeases(db(), { enqueueJob: async () => {} }),
        reclaimExpiredLeases(db(), { enqueueJob: async () => {} }),
      ])
      const oursCount =
        (r1.reclaimed.includes(runId) ? 1 : 0) + (r2.reclaimed.includes(runId) ? 1 : 0)
      assert.equal(oursCount, 1)

      const [l1, l2] = await Promise.all([
        acquireLease(db(), runId, 'w-race-a'),
        acquireLease(db(), runId, 'w-race-b'),
      ])
      const winners = [l1, l2].filter((x): x is WorkerLeaseContext => x !== null)
      assert.equal(winners.length, 1)
      assert.equal(winners[0]?.leaseGeneration, 2)

      const [row] = await db()
        .select({ recoveryCount: runs.recoveryCount, leaseGeneration: runs.leaseGeneration })
        .from(runs)
        .where(eq(runs.id, runId))
      assert.equal(row?.recoveryCount, 1)
      assert.equal(row?.leaseGeneration, 2)
    })
  },
)
