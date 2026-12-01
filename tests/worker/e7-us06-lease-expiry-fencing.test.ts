import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { type Db } from '../../server/db/client.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { createPostgresRecorder } from '../../server/worker/recorder.ts'
import {
  acquireLease,
  assertActiveLease,
  FencedWorkerError,
  reclaimExpiredLeases,
  releaseLease,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'
import { startHeartbeat } from '../../server/worker/heartbeat.ts'
import { guardPublishing } from '../../server/worker/index.ts'
import { type GitProvider } from '../../server/agent/deps.ts'

const RUN_ID = '00000000-0000-4000-8000-000000000606'
const REPO_ID = '00000000-0000-4000-8000-000000000101'
const SHA_A = 'a'.repeat(40)

describe('E7 US-06 — Lease Expiry and Stale Worker Fencing', () => {
  it('blocks all remote mutations and zombie DB writes when a worker loses its lease before git.push', async () => {
    const baseMs = Date.now()
    let clock = new Date(baseMs - 120_000)
    const state = {
      id: RUN_ID,
      status: 'queued',
      kind: 'ci',
      execution: 'worker' as const,
      repositoryId: REPO_ID,
      sourceSha: SHA_A,
      idempotencyKey: 'ci:lease:606',
      leaseOwner: null as string | null,
      leaseToken: null as string | null,
      leaseGeneration: 0,
      leasedUntil: null as Date | null,
      heartbeatAt: null as Date | null,
      recoveryCount: 0,
      version: 1,
    }
    const remotePushes: string[] = []
    const publications: Array<{ worker: string; prNumber: number }> = []
    const patchWrites: string[] = []
    const audits: string[] = []

    const assertMatchesState = (isAcquire: boolean) => {
      if (isAcquire) {
        return (
          state.status === 'queued' ||
          (state.status === 'running' &&
            (!state.leasedUntil || state.leasedUntil.getTime() <= clock.getTime()))
        )
      }
      return true
    }

    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => [
                {
                  id: state.id,
                  status: state.status,
                  leaseOwner: state.leaseOwner,
                  leaseToken: state.leaseToken,
                  leaseGeneration: state.leaseGeneration,
                  leasedUntil: state.leasedUntil,
                },
              ],
            }),
          }),
        }),
      }),
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
        const tx = {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [],
                orderBy: () => ({ limit: async () => [] }),
                for: (_mode: string) => ({
                  limit: async () =>
                    _mode === 'update'
                      ? state.status === 'running' &&
                        state.leasedUntil !== null &&
                        state.leasedUntil.getTime() <= clock.getTime()
                        ? [
                            {
                              id: state.id,
                              kind: state.kind,
                              repositoryId: state.repositoryId,
                              sourceSha: state.sourceSha,
                              idempotencyKey: state.idempotencyKey,
                              recoveryCount: state.recoveryCount,
                            },
                          ]
                        : []
                      : [
                          {
                            id: state.id,
                            status: state.status,
                            leaseOwner: state.leaseOwner,
                            leaseToken: state.leaseToken,
                            leaseGeneration: state.leaseGeneration,
                            leasedUntil: state.leasedUntil,
                          },
                        ],
                }),
              }),
            }),
          }),
          update: () => ({
            set: (values: Record<string, unknown>) => ({
              where: () => {
                // Distinguish releaseLease (must match active leaseOwner+token+generation)
                const isReleaseAttempt =
                  values.leaseOwner === null &&
                  values.leaseToken === null &&
                  values.status !== 'failed' &&
                  typeof values.recoveryCount !== 'number'
                if (isReleaseAttempt) {
                  // releaseLease path only runs when stale worker failed pre-check or active worker holds lease;
                  // test passes explicit stale guard via state check helper below
                }
                const isAcquire =
                  values.status === 'running' && typeof values.leaseOwner === 'string'
                if (!assertMatchesState(isAcquire)) {
                  return { returning: async () => [] }
                }
                if (values.status !== undefined) state.status = String(values.status)
                if (values.leaseOwner !== undefined) {
                  state.leaseOwner = values.leaseOwner as string | null
                }
                if (values.leaseToken !== undefined) {
                  state.leaseToken = values.leaseToken as string | null
                }
                if (values.leasedUntil !== undefined) {
                  state.leasedUntil = values.leasedUntil as Date | null
                }
                if (values.heartbeatAt !== undefined) {
                  state.heartbeatAt = values.heartbeatAt as Date | null
                }
                if (typeof values.recoveryCount === 'number') {
                  state.recoveryCount = values.recoveryCount
                }
                if (isAcquire) state.leaseGeneration += 1
                state.version += 1
                return {
                  returning: async () => [{ id: state.id, leaseGeneration: state.leaseGeneration }],
                }
              },
            }),
          }),
          insert: () => ({
            values: (val: Record<string, unknown>) => {
              if ('eventType' in val) {
                audits.push(String(val.eventType))
                return Promise.resolve()
              }
              if ('candidateHash' in val && 'outcome' in val) {
                patchWrites.push(String(val.candidateHash))
                return {
                  onConflictDoUpdate: async () => {},
                }
              }
              if ('verdict' in val) {
                return {
                  onConflictDoUpdate: async () => {},
                }
              }
              return Promise.resolve()
            },
          }),
          execute: async () => {
            publications.push({
              worker: state.leaseOwner ?? 'unknown',
              prNumber: publications.length + 10,
            })
            return { rows: [{ id: randomUUID() }] }
          },
        }
        return cb(tx)
      },
    } as unknown as Db

    // Worker 1 acquires lease generation 1
    const w1Lease = await acquireLease(db, RUN_ID, 'worker-1', { now: clock, ttlMs: 10_000 })
    assert.ok(w1Lease)
    assert.equal(w1Lease.leaseGeneration, 1)

    // Fault triggers lease expiration + reclaim + Worker 2 takeover right before Worker 1 tries to publish
    let w2Lease: WorkerLeaseContext | null = null
    const injector = createTestFaultInjector([
      {
        checkpoint: 'git.push.before',
        runId: RUN_ID,
        trigger: { kind: 'once' },
        action: {
          kind: 'effect',
          effect: async () => {
            clock = new Date(baseMs)
            await reclaimExpiredLeases(db, {
              now: clock,
              enqueueJob: async () => {},
            })
            w2Lease = await acquireLease(db, RUN_ID, 'worker-2', { now: clock, ttlMs: 120_000 })
          },
        },
      },
    ])

    const w1Git = guardPublishing(
      {
        push: async (branch: string) => {
          remotePushes.push(`worker-1:${branch}`)
          return SHA_A
        },
        openPr: async () => ({ number: 1, url: 'https://github.com/octo/repo/pull/1' }),
        mergePr: async () => {},
      } as unknown as GitProvider,
      async () => false,
      async () => {
        await injector.check('git.push.before', { runId: RUN_ID })
        await assertActiveLease(db, w1Lease, clock)
      },
    )

    // Stale Worker 1 blocked before remote push or PR creation
    await assert.rejects(() => w1Git.push(`adamant/${RUN_ID}`), FencedWorkerError)
    await assert.rejects(
      () => w1Git.openPr(`adamant/${RUN_ID}`, 'main', 't', 'b'),
      FencedWorkerError,
    )
    assert.equal(remotePushes.length, 0)

    // Stale Worker 1 recorder writes are blocked with FencedWorkerError
    const w1Recorder = createPostgresRecorder(db, {
      runId: RUN_ID,
      repositoryId: REPO_ID,
      execution: 'worker',
      lease: w1Lease,
    })
    await assert.rejects(
      () =>
        w1Recorder.patchAttempt({
          attemptNumber: 1,
          candidateHash: SHA_A,
          outcome: 'success',
          patchDiff: 'diff',
        }),
      FencedWorkerError,
    )
    await assert.rejects(
      () =>
        w1Recorder.prPublication({
          prNumber: 99,
          prUrl: 'https://github.com/octo/repo/pull/99',
          baseSha: SHA_A,
          candidateHash: SHA_A,
          headSha: SHA_A,
        }),
      FencedWorkerError,
    )
    assert.equal(patchWrites.length, 0)
    assert.equal(publications.length, 0)

    // Active Worker 2 (generation 2) succeeds cleanly as single publication owner
    assert.ok(w2Lease)
    const activeLease2 = w2Lease as WorkerLeaseContext
    assert.equal(activeLease2.leaseGeneration, 2)
    await assertActiveLease(db, activeLease2, clock)

    const w2Recorder = createPostgresRecorder(db, {
      runId: RUN_ID,
      repositoryId: REPO_ID,
      execution: 'worker',
      lease: activeLease2,
    })
    await w2Recorder.prPublication({
      prNumber: 10,
      prUrl: 'https://github.com/octo/repo/pull/10',
      baseSha: SHA_A,
      candidateHash: SHA_A,
      headSha: SHA_A,
    })
    assert.deepEqual(publications, [{ worker: 'worker-2', prNumber: 10 }])
    assert.ok(audits.includes('run.reclaimed'))
    assert.equal(state.leaseOwner, 'worker-2')
    assert.equal(state.leaseGeneration, 2)
  })

  it('aborts active AbortController with FencedWorkerError when heartbeat loses superseded lease', async () => {
    const abortController = new AbortController()
    const fencedErrors: Error[] = []
    const staleLease: WorkerLeaseContext = {
      runId: RUN_ID,
      workerId: 'worker-1',
      leaseToken: randomUUID(),
      leaseGeneration: 1,
      leasedUntil: new Date('2026-11-30T10:02:00.000Z'),
    }

    const db = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [], // 0 rows updated -> lease superseded
          }),
        }),
      }),
    } as unknown as Db

    const handle = startHeartbeat(db, staleLease, abortController, {
      intervalMs: 60_000,
      onFenced: (err) => {
        fencedErrors.push(err)
      },
    })

    const renewed = await handle.renewOnce()
    await handle.stop()

    assert.equal(renewed, false)
    assert.equal(abortController.signal.aborted, true)
    assert.ok(abortController.signal.reason instanceof FencedWorkerError)
    assert.equal(fencedErrors.length, 1)
    assert.ok(fencedErrors[0] instanceof FencedWorkerError)
    void releaseLease
  })
})
