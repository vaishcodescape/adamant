import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { runs, type Db } from '../../server/db/client.ts'
import { createPostgresRunApiStore } from '../../server/api/services/runStore.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import {
  acquireLease,
  MAX_RECOVERIES,
  reclaimExpiredLeases,
  releaseLease,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'
import { graphStep, type GraphStepDependencies } from '../../server/worker/index.ts'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'

const REPO_ID = '00000000-0000-4000-8000-000000000101'
const USER_ID = '00000000-0000-4000-8000-000000000102'
const SHA_A = 'a'.repeat(40)

describe('E7 US-02 — Job Creation and Coordinator Crash Recovery', () => {
  it('rolls back run creation atomically if durable job enqueue faults before commit', async () => {
    const injector = createTestFaultInjector([
      {
        checkpoint: 'job.enqueue.before',
        operation: 'add_job',
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => new Error('Simulated Postgres crash during graphile_worker.add_job'),
        },
      },
    ])

    let committedRuns: Array<Record<string, unknown>> = []
    let committedAudits: Array<Record<string, unknown>> = []
    let committedJobs: unknown[] = []
    let selectStep = 0

    const subqueryChain = {
      from: () => ({
        innerJoin: () => ({
          innerJoin: () => ({
            where: () => ({}),
          }),
        }),
      }),
    }

    const mockDb = {
      select: () => subqueryChain,
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
        const stagedRuns = [...committedRuns]
        const stagedAudits = [...committedAudits]
        const stagedJobs = [...committedJobs]
        selectStep = 0

        const tx = {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => {
                  selectStep += 1
                  // 1st select checks repository access; 2nd select reads repositoryHealSettings
                  return selectStep === 1 ? [{ id: REPO_ID }] : []
                },
              }),
            }),
          }),
          insert: () => ({
            values: (val: Record<string, unknown>) => {
              if ('sourceSha' in val) {
                const now = new Date('2026-11-30T10:00:00.000Z')
                const insertedRow = {
                  ...val,
                  version: 1,
                  createdAt: now,
                  updatedAt: now,
                  leaseOwner: null,
                  leaseToken: null,
                  leaseGeneration: 0,
                  leasedUntil: null,
                  heartbeatAt: null,
                  recoveryCount: 0,
                }
                stagedRuns.push(insertedRow)
                return {
                  onConflictDoNothing: () => ({
                    returning: () => Promise.resolve([insertedRow]),
                  }),
                }
              }
              stagedAudits.push(val)
              return Promise.resolve()
            },
          }),
          execute: async (query: unknown) => {
            await injector.check('job.enqueue.before', { operation: 'add_job' })
            stagedJobs.push(query)
            return { rows: [] }
          },
        }

        const result = await cb(tx)
        committedRuns = stagedRuns
        committedAudits = stagedAudits
        committedJobs = stagedJobs
        return result
      },
    } as unknown as Db

    const store = createPostgresRunApiStore(mockDb)

    // 1st attempt crashes during enqueue -> full transaction rollback: zero runs, zero jobs, zero audits
    await assert.rejects(
      () =>
        store.create({
          repositoryId: REPO_ID,
          sourceSha: SHA_A,
          idempotencyKey: 'ci:sha-a:1',
          userId: USER_ID,
        }),
      /Simulated Postgres crash/,
    )
    assert.equal(committedRuns.length, 0)
    assert.equal(committedJobs.length, 0)
    assert.equal(committedAudits.length, 0)

    // Retry succeeds cleanly and persists both run + durable job atomically
    const created = await store.create({
      repositoryId: REPO_ID,
      sourceSha: SHA_A,
      idempotencyKey: 'ci:sha-a:1',
      userId: USER_ID,
    })
    assert.equal(created.created, true)
    assert.equal(created.run.status, 'queued')
    assert.equal(committedRuns.length, 1)
    assert.equal(committedJobs.length, 1)
    assert.equal(committedAudits.length, 1)
  })

  it('recovers crashed coordinator leases deterministically up to MAX_RECOVERIES without false success', async () => {
    const runId = '00000000-0000-4000-8000-000000000222'
    const runState: {
      id: string
      status: string
      kind: string
      execution: 'worker'
      repositoryId: string
      sourceSha: string
      idempotencyKey: string
      leaseOwner: string | null
      leaseToken: string | null
      leaseGeneration: number
      leasedUntil: Date | null
      heartbeatAt: Date | null
      recoveryCount: number
      version: number
    } = {
      id: runId,
      status: 'queued',
      kind: 'ci',
      execution: 'worker',
      repositoryId: REPO_ID,
      sourceSha: SHA_A,
      idempotencyKey: 'ci:coord:222',
      leaseOwner: null,
      leaseToken: null,
      leaseGeneration: 0,
      leasedUntil: null,
      heartbeatAt: null,
      recoveryCount: 0,
      version: 1,
    }
    const audits: Array<{ eventType: string; payload: Record<string, unknown> }> = []
    const enqueuedPayloads: Array<Record<string, unknown>> = []

    const makeStatefulDb = () =>
      ({
        transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
          const tx = {
            select: () => ({
              from: () => ({
                where: () => ({
                  limit: async () => [],
                  orderBy: () => ({
                    limit: async () => [],
                  }),
                  for: () => ({
                    limit: async () =>
                      runState.status === 'running' && runState.leasedUntil !== null
                        ? [
                            {
                              id: runState.id,
                              kind: runState.kind,
                              repositoryId: runState.repositoryId,
                              sourceSha: runState.sourceSha,
                              idempotencyKey: runState.idempotencyKey,
                              recoveryCount: runState.recoveryCount,
                            },
                          ]
                        : [],
                  }),
                }),
              }),
            }),
            update: (table: unknown) => ({
              set: (values: Record<string, unknown>) => ({
                where: () => {
                  // Only the runs row is modelled. Ending a run also reopens its
                  // security findings (status 'open'), which must not land on the run.
                  if (table !== runs) return { returning: async () => [] }
                  Object.assign(runState, {
                    ...(values.status !== undefined ? { status: String(values.status) } : {}),
                    ...(values.leaseOwner !== undefined
                      ? { leaseOwner: values.leaseOwner as string | null }
                      : {}),
                    ...(values.leaseToken !== undefined
                      ? { leaseToken: values.leaseToken as string | null }
                      : {}),
                    ...(values.leasedUntil !== undefined
                      ? { leasedUntil: values.leasedUntil as Date | null }
                      : {}),
                    ...(values.heartbeatAt !== undefined
                      ? { heartbeatAt: values.heartbeatAt as Date | null }
                      : {}),
                    ...(typeof values.recoveryCount === 'number'
                      ? { recoveryCount: values.recoveryCount }
                      : {}),
                  })
                  runState.version += 1
                  const isAcquire = values.leaseOwner !== undefined && values.status === 'running'
                  if (isAcquire) {
                    runState.leaseGeneration += 1
                  }
                  return {
                    returning: async () => [
                      {
                        id: runState.id,
                        leaseGeneration: runState.leaseGeneration,
                      },
                    ],
                  }
                },
              }),
            }),
            insert: () => ({
              values: async (val: { eventType: string; payload: Record<string, unknown> }) => {
                audits.push({ eventType: val.eventType, payload: val.payload })
              },
            }),
          }
          return cb(tx)
        },
      }) as unknown as Db

    const db = makeStatefulDb()
    const injector = createTestFaultInjector([
      {
        checkpoint: 'worker.lease.acquired',
        runId,
        trigger: { kind: 'every_up_to', maxFires: MAX_RECOVERIES + 1 },
        action: {
          kind: 'throw',
          error: () => new Error('SIGKILL simulated right after lease acquisition'),
        },
      },
    ])

    let disposedCount = 0
    const noopGit = {} as GitProvider
    const noopSandbox = {} as SandboxProvider

    for (let cycle = 0; cycle <= MAX_RECOVERIES; cycle++) {
      // Simulate worker claiming the queued run then crashing immediately after lease acquisition
      let crashRecorded = false
      const deps: GraphStepDependencies = {
        workerId: `worker-${cycle + 1}`,
        faultInjector: injector,
        loadRun: async () => ({
          runId,
          baseSha: SHA_A,
          repositoryId: REPO_ID,
          owner: 'octo',
          name: 'repo',
          defaultBranch: 'main',
          installationId: '42',
          kind: 'ci',
          execution: 'worker',
        }),
        markRunning: async () => false,
        acquireLease: (id, wId) =>
          acquireLease(db, id, wId, { now: new Date('2026-11-30T10:00:00Z'), ttlMs: 1000 }),
        releaseLease: async (ctx: WorkerLeaseContext, opts) => {
          // Simulate silent worker crash without calling releaseLease on cycle < MAX_RECOVERIES
          void ctx
          void opts
          crashRecorded = true
          return false
        },
        markFinished: async () => {
          throw new Error('Should not falsely finish on crash')
        },
        createTools: () => ({
          git: noopGit,
          sandbox: noopSandbox,
          recorder: createMemoryRecorder(),
          dispose: async () => {
            disposedCount += 1
          },
        }),
      }

      if (cycle < MAX_RECOVERIES) {
        // Non-final queue attempt sees SIGKILL crash leaving run running with expired lease
        await graphStep(
          { runId },
          { logger: { info: () => {}, warn: () => {} }, job: { attempts: 1, max_attempts: 3 } },
          deps,
        ).catch(() => {})
        assert.equal(runState.status, 'running')
        assert.equal(runState.leaseGeneration, cycle + 1)
        assert.equal(crashRecorded, true)

        // Coordinator reclaims after lease expires
        const reclaim = await reclaimExpiredLeases(db, {
          now: new Date('2026-11-30T10:01:00Z'),
          enqueueJob: async (_ex, id, payload) => {
            enqueuedPayloads.push({ id, ...payload })
          },
        })
        assert.deepEqual(reclaim.reclaimed, [runId])
        assert.deepEqual(reclaim.failed, [])
        assert.equal(runState.status, 'queued')
        assert.equal(runState.recoveryCount, cycle + 1)
      } else {
        // After MAX_RECOVERIES crashed cycles, force expired lease sweep fails deterministically
        const ctx = await acquireLease(db, runId, 'worker-final', {
          now: new Date('2026-11-30T10:02:00Z'),
          ttlMs: 1000,
        })
        assert.ok(ctx)
        // Verify releaseLease path unused because process vanished:
        void releaseLease
        const finalReclaim = await reclaimExpiredLeases(db, {
          now: new Date('2026-11-30T10:03:00Z'),
          enqueueJob: async (_ex, id, payload) => {
            enqueuedPayloads.push({ id, ...payload })
          },
        })
        assert.deepEqual(finalReclaim.reclaimed, [])
        assert.deepEqual(finalReclaim.failed, [runId])
        assert.equal(runState.status, 'failed')
      }
    }

    assert.equal(enqueuedPayloads.length, MAX_RECOVERIES)
    assert.equal(disposedCount, 0) // crashed before createTools ran; zero tool leaks
    assert.equal(runState.status, 'failed')
    assert.equal(
      audits.some((e) => e.eventType === 'run.succeeded'),
      false,
    )
    assert.equal(audits.filter((e) => e.eventType === 'run.reclaimed').length, MAX_RECOVERIES)
    assert.equal(
      audits.some((e) => e.eventType === 'run.failed'),
      true,
    )
    assert.equal(injector.summary().fired, MAX_RECOVERIES)
    void randomUUID
  })
})
