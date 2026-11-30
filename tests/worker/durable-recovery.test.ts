import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { type Db, runs } from '../../server/db/client.ts'
import { createPostgresRecorder } from '../../server/worker/recorder.ts'
import {
  acquireLease,
  createRunStore,
  deferRun,
  FencedWorkerError,
  MissingWorkerLeaseError,
  reclaimExpiredLeases,
  releaseLease,
  renewLease,
  setRunKind,
  type HealRun,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'
import { startHeartbeat } from '../../server/worker/heartbeat.ts'
import { graphStep, type GraphStepDependencies } from '../../server/worker/index.ts'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'

const RUN_ID = '00000000-0000-0000-0000-000000000001'
const WORKER_1 = 'worker-1'

function makeLease(overrides: Partial<WorkerLeaseContext> = {}): WorkerLeaseContext {
  return {
    runId: RUN_ID,
    workerId: WORKER_1,
    leaseToken: randomUUID(),
    leaseGeneration: 1,
    leasedUntil: new Date(Date.now() + 120_000),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// 1. FINDING-US08-01: Fail-Closed Recorder Fencing Tests
// ---------------------------------------------------------------------------

describe('FINDING-US08-01 — Fail-Closed Recorder Fencing', () => {
  it('throws MissingWorkerLeaseError when execution=worker and lease context is omitted', async () => {
    const mockDb = {
      transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(mockDb as unknown as Db),
    } as unknown as Db

    const recorder = createPostgresRecorder(mockDb, {
      runId: RUN_ID,
      repositoryId: 'repo-1',
      execution: 'worker',
      // lease omitted
    })

    await assert.rejects(
      () =>
        recorder.patchAttempt({
          attemptNumber: 1,
          candidateHash: 'a'.repeat(64),
          outcome: 'success',
          patchDiff: 'diff --git a/x b/x',
        }),
      (err: unknown) => {
        assert.ok(err instanceof MissingWorkerLeaseError)
        assert.match(err.message, new RegExp(RUN_ID))
        return true
      },
    )

    await assert.rejects(
      () =>
        recorder.sandboxResult({
          attemptNumber: 1,
          candidateHash: 'a'.repeat(64),
          baseSha: 'b'.repeat(40),
          commands: ['pnpm test'],
          verdict: 'pass',
        }),
      (err: unknown) => {
        assert.ok(err instanceof MissingWorkerLeaseError)
        return true
      },
    )

    await assert.rejects(
      () =>
        recorder.prPublication({
          prNumber: 42,
          prUrl: 'https://github.com/org/repo/pull/42',
          baseSha: 'b'.repeat(40),
          candidateHash: 'a'.repeat(64),
          headSha: 'c'.repeat(40),
        }),
      (err: unknown) => {
        assert.ok(err instanceof MissingWorkerLeaseError)
        return true
      },
    )
  })

  it('allows telemetry (audit, toolInvocation) when execution=worker without lease context', async () => {
    const insertedTables: string[] = []
    const mockDb = {
      insert: (table: unknown) => ({
        values: async () => {
          insertedTables.push(table === runs ? 'runs' : 'telemetry')
        },
      }),
    } as unknown as Db

    const recorder = createPostgresRecorder(mockDb, {
      runId: RUN_ID,
      repositoryId: 'repo-1',
      execution: 'worker',
      // lease omitted
    })

    // Telemetry must never fail closed or throw on missing lease
    await recorder.audit('run.heartbeat_info', { test: true })
    await recorder.toolInvocation({
      tool: 'git_status',
      args: {},
      outcome: 'ok',
      startedAt: new Date(),
    })

    assert.equal(insertedTables.length, 2)
  })

  it('allows patchAttempt, sandboxResult, and prPublication when execution=local without lease context', async () => {
    const insertedRecords: string[] = []
    const mockTx = {
      insert: () => ({
        values: () => ({
          onConflictDoUpdate: async () => {
            insertedRecords.push('upsert')
          },
          onConflictDoNothing: async () => {
            insertedRecords.push('insert')
          },
        }),
      }),
    }
    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockTx),
    } as unknown as Db

    const recorder = createPostgresRecorder(mockDb, {
      runId: RUN_ID,
      repositoryId: 'repo-1',
      execution: 'local',
      // lease omitted for local desktop execution
    })

    await recorder.patchAttempt({
      attemptNumber: 1,
      candidateHash: 'a'.repeat(64),
      outcome: 'success',
      patchDiff: 'diff',
    })

    await recorder.sandboxResult({
      attemptNumber: 1,
      candidateHash: 'a'.repeat(64),
      baseSha: 'b'.repeat(40),
      commands: ['pnpm test'],
      verdict: 'pass',
    })

    await recorder.prPublication({
      prNumber: 10,
      prUrl: 'https://github.com/org/repo/pull/10',
      baseSha: 'b'.repeat(40),
      candidateHash: 'a'.repeat(64),
      headSha: 'c'.repeat(40),
    })

    assert.equal(insertedRecords.length, 3)
  })
})

// ---------------------------------------------------------------------------
// 2. FINDING-US08-02: Terminal Status Fencing Tests
// ---------------------------------------------------------------------------

describe('FINDING-US08-02 — Fence Terminal Completion in RunStore', () => {
  it('throws FencedWorkerError if a stale worker calls markFinished with superseded lease context', async () => {
    const mockDb = {
      transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(mockDb as unknown as Db),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [], // 0 rows updated because generation was superseded
          }),
        }),
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)
    const staleLease = makeLease({ leaseGeneration: 1 })

    await assert.rejects(
      () => store.markFinished(RUN_ID, 'succeeded', undefined, staleLease),
      (err: unknown) => {
        assert.ok(err instanceof FencedWorkerError)
        assert.match(err.message, /lease was lost or superseded/)
        return true
      },
    )
  })

  it('successfully marks terminal status when lease context matches active database record', async () => {
    let statusSet: string | undefined
    let auditEvent: string | undefined

    const mockDb = {
      transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(mockDb as unknown as Db),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          statusSet = vals.status as string
          return {
            where: () => ({
              returning: async () => [{ id: RUN_ID }],
            }),
          }
        },
      }),
      insert: () => ({
        values: async (vals: { eventType: string }) => {
          auditEvent = vals.eventType
        },
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)
    const validLease = makeLease({ leaseGeneration: 2 })

    await store.markFinished(RUN_ID, 'succeeded', undefined, validLease)
    assert.equal(statusSet, 'succeeded')
    assert.equal(auditEvent, 'run.succeeded')
  })

  it('rejects markFinished without lease context if database run has execution=worker and active leaseOwner', async () => {
    const mockDb = {
      transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(mockDb as unknown as Db),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ execution: 'worker', leaseOwner: 'worker-stale' }],
          }),
        }),
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)

    await assert.rejects(
      () => store.markFinished(RUN_ID, 'failed', 'Unfenced call attempt'),
      (err: unknown) => {
        assert.ok(err instanceof FencedWorkerError)
        assert.match(
          err.message,
          /Cannot mark worker-managed run .* finished without active lease context/,
        )
        return true
      },
    )
  })

  it('permits markFinished without lease context if database run has execution=local', async () => {
    let setStatusCalled = false
    const mockDb = {
      transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(mockDb as unknown as Db),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ execution: 'local', leaseOwner: null }],
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              setStatusCalled = true
              return [{ id: RUN_ID }]
            },
          }),
        }),
      }),
      insert: () => ({
        values: async () => {},
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)
    await store.markFinished(RUN_ID, 'succeeded')
    assert.equal(setStatusCalled, true)
  })
})

// ---------------------------------------------------------------------------
// 3. FINDING-US08-03: graphStep Lease Context Propagation Tests
// ---------------------------------------------------------------------------

describe('FINDING-US08-03 — graphStep Active Lease Propagation', () => {
  const dummyGit = {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => 'sha-head',
    openPr: async () => ({ number: 1, url: 'https://example.com' }),
    mergePr: async () => {},
    getFailureLogs: async () => '',
    readFile: async () => null,
    resetToBase: async () => {},
    listFiles: async () => [],
    search: async () => '',
    conflictStillActive: async () => false,
  } as GitProvider

  const dummySandbox = {
    runValidation: async () => ({ verdict: 'pass' as const, commands: [], output: '' }),
  } as SandboxProvider

  it('forwards active lease from acquireLease into createTools and markFinished', async () => {
    const activeLease = makeLease({ leaseGeneration: 3 })
    let toolsRun: HealRun | undefined
    let finishedLease: WorkerLeaseContext | undefined

    const deps: GraphStepDependencies = {
      loadRun: async () => ({
        runId: RUN_ID,
        baseSha: 'sha-base',
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '123',
        execution: 'worker',
      }),
      acquireLease: async () => activeLease,
      markRunning: async () => true,
      createTools: (run: HealRun) => {
        toolsRun = run
        return { git: dummyGit, sandbox: dummySandbox, recorder: createMemoryRecorder() }
      },
      markFinished: async (_runId, _status, _reason, context) => {
        finishedLease = context
      },
      repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
    }

    // Stub graph compile/invoke by testing graphStep flow
    await graphStep(
      { runId: RUN_ID },
      { logger: { info: () => {}, warn: () => {}, error: () => {} } },
      deps,
    )

    assert.ok(toolsRun)
    assert.deepEqual(toolsRun.lease, activeLease)
    assert.deepEqual(finishedLease, activeLease)
  })

  it('exits cleanly and does not call markFinished when worker is fenced during execution', async () => {
    let markFinishedCalled = false
    const activeLease = makeLease({ leaseGeneration: 1 })

    const deps: GraphStepDependencies = {
      loadRun: async () => ({
        runId: RUN_ID,
        baseSha: 'sha-base',
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '123',
        execution: 'worker',
      }),
      acquireLease: async () => activeLease,
      markRunning: async () => true,
      createTools: () => {
        // Simulates recorder or tool throwing FencedWorkerError
        throw new FencedWorkerError('Worker lease expired')
      },
      markFinished: async () => {
        markFinishedCalled = true
      },
    }

    let warned = false
    await graphStep(
      { runId: RUN_ID },
      {
        logger: {
          info: () => {},
          warn: () => {
            warned = true
          },
          error: () => {},
        },
      },
      deps,
    )

    assert.equal(markFinishedCalled, false)
    assert.equal(warned, true)
  })
})

// ---------------------------------------------------------------------------
// 4. Heartbeat and Lease Renewal Tests
// ---------------------------------------------------------------------------

describe('Heartbeat and Lease Renewal (renewLease & startHeartbeat)', () => {
  it('renewLease updates leasedUntil and heartbeatAt when lease parameters match', async () => {
    let capturedValues: Record<string, unknown> | undefined
    const mockDb = {
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          capturedValues = vals
          return {
            where: () => ({
              returning: async () => [{ id: RUN_ID }],
            }),
          }
        },
      }),
    } as unknown as Db

    const lease = makeLease()
    const now = new Date('2026-11-23T12:00:00Z')
    const renewed = await renewLease(mockDb, lease, { ttlMs: 120_000, now })

    assert.equal(renewed, true)
    assert.ok(capturedValues)
    assert.deepEqual(capturedValues.heartbeatAt, now)
    assert.deepEqual(capturedValues.leasedUntil, new Date('2026-11-23T12:02:00Z'))
  })

  it('renewLease returns false when lease record was superseded or expired', async () => {
    const mockDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [], // 0 rows updated
          }),
        }),
      }),
    } as unknown as Db

    const lease = makeLease()
    const renewed = await renewLease(mockDb, lease)
    assert.equal(renewed, false)
  })

  it('startHeartbeat triggers abort on AbortController when renewal returns false (fenced)', async () => {
    const mockDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [], // renewal failed / fenced
          }),
        }),
      }),
    } as unknown as Db

    const lease = makeLease()
    const abortController = new AbortController()
    let fencedErrorCaught: Error | undefined

    const handle = startHeartbeat(mockDb, lease, abortController, {
      intervalMs: 10_000,
      onFenced: (err) => {
        fencedErrorCaught = err
      },
    })

    const result = await handle.renewOnce()
    assert.equal(result, false)
    assert.equal(abortController.signal.aborted, true)
    assert.ok(fencedErrorCaught instanceof FencedWorkerError)

    await handle.stop()
  })

  it('startHeartbeat retries transient errors and aborts if persistent past max failure window', async () => {
    let attempts = 0
    let simulatedTime = new Date('2026-11-23T12:00:00Z').getTime()

    const mockDb = {
      update: () => {
        attempts += 1
        throw new Error('Neon connection drop')
      },
    } as unknown as Db

    const lease = makeLease()
    const abortController = new AbortController()
    let fencedError: Error | undefined

    const handle = startHeartbeat(mockDb, lease, abortController, {
      maxFailureWindowMs: 90_000,
      retryDelaysMs: [10, 20, 40],
      now: () => new Date(simulatedTime),
      sleep: async () => {
        // Advance virtual time past 90s window
        simulatedTime += 95_000
      },
      onFenced: (err) => {
        fencedError = err
      },
    })

    const result = await handle.renewOnce()
    assert.equal(result, false)
    assert.ok(attempts >= 2)
    assert.equal(abortController.signal.aborted, true)
    assert.ok(fencedError instanceof FencedWorkerError)
    assert.match(fencedError.message, /exceeded 90000ms window/)

    await handle.stop()
  })

  it('startHeartbeat stop() halts recurrence cleanly', async () => {
    let renewalCount = 0
    const mockDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              renewalCount += 1
              return [{ id: RUN_ID }]
            },
          }),
        }),
      }),
    } as unknown as Db

    const lease = makeLease()
    const abortController = new AbortController()
    const handle = startHeartbeat(mockDb, lease, abortController, {
      intervalMs: 1_000,
    })

    await handle.renewOnce()
    assert.equal(renewalCount, 1)

    await handle.stop()
    // Further renewOnce calls should be no-ops
    const afterStop = await handle.renewOnce()
    assert.equal(afterStop, false)
  })
})

// ---------------------------------------------------------------------------
// 5. Worker Lease Reclamation Sweep Tests (reclaimExpiredLeases)
// ---------------------------------------------------------------------------

describe('Worker Lease Reclamation Sweep (reclaimExpiredLeases)', () => {
  it('reclaims expired worker runs when recoveryCount < 3 and enqueues replacement graph_step', async () => {
    let statusUpdated: string | undefined
    let nextRecoveryCount: number | undefined
    let auditEventType: string | undefined
    let enqueuedRunId: string | undefined

    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => [{ id: RUN_ID, recoveryCount: 1 }],
            }),
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          statusUpdated = vals.status as string
          nextRecoveryCount = vals.recoveryCount as number
          return {
            where: () => ({}),
          }
        },
      }),
      insert: () => ({
        values: async (vals: { eventType: string }) => {
          auditEventType = vals.eventType
        },
      }),
    }

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockTx),
    } as unknown as Db

    const result = await reclaimExpiredLeases(mockDb, {
      now: new Date('2026-11-23T12:00:00Z'),
      maxRecoveries: 3,
      enqueueJob: async (_tx, id) => {
        enqueuedRunId = id
      },
    })

    assert.deepEqual(result.reclaimed, [RUN_ID])
    assert.deepEqual(result.failed, [])
    assert.equal(statusUpdated, 'queued')
    assert.equal(nextRecoveryCount, 2)
    assert.equal(auditEventType, 'run.reclaimed')
    assert.equal(enqueuedRunId, RUN_ID)
  })

  it('fails expired worker runs when recoveryCount >= 3 without enqueuing replacement job', async () => {
    let statusUpdated: string | undefined
    let auditEventType: string | undefined
    let enqueueJobCalled = false

    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => [{ id: RUN_ID, recoveryCount: 3 }],
            }),
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          // A dead heal also reopens its findings. That write is not the run's status.
          if (vals.status === 'failed' || vals.status === 'queued') {
            statusUpdated = vals.status
          }
          return {
            where: () => ({}),
          }
        },
      }),
      insert: () => ({
        values: async (vals: { eventType: string }) => {
          auditEventType = vals.eventType
        },
      }),
    }

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockTx),
    } as unknown as Db

    const result = await reclaimExpiredLeases(mockDb, {
      now: new Date('2026-11-23T12:00:00Z'),
      maxRecoveries: 3,
      enqueueJob: async () => {
        enqueueJobCalled = true
      },
    })

    assert.deepEqual(result.reclaimed, [])
    assert.deepEqual(result.failed, [RUN_ID])
    assert.equal(statusUpdated, 'failed')
    assert.equal(auditEventType, 'run.failed')
    assert.equal(enqueueJobCalled, false)
  })

  it('returns empty lists when no expired runs are found', async () => {
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => [], // No expired runs
            }),
          }),
        }),
      }),
    }

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockTx),
    } as unknown as Db

    const result = await reclaimExpiredLeases(mockDb)
    assert.deepEqual(result.reclaimed, [])
    assert.deepEqual(result.failed, [])
  })

  it('correctly partitions mixed batch of reclaimed and exhausted runs in single transaction', async () => {
    const runA = '00000000-0000-0000-0000-00000000000A'
    const runB = '00000000-0000-0000-0000-00000000000B'
    const enqueued: string[] = []

    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => [
                { id: runA, recoveryCount: 0 }, // reclaimable
                { id: runB, recoveryCount: 3 }, // exhausted
              ],
            }),
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({}),
        }),
      }),
      insert: () => ({
        values: async () => {},
      }),
    }

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockTx),
    } as unknown as Db

    const result = await reclaimExpiredLeases(mockDb, {
      enqueueJob: async (_tx, id) => {
        enqueued.push(id)
      },
    })

    assert.deepEqual(result.reclaimed, [runA])
    assert.deepEqual(result.failed, [runB])
    assert.deepEqual(enqueued, [runA])
  })
})

// ---------------------------------------------------------------------------
// 6. FINDING-US08-06: Fail-Closed markFinished Fencing Even When leaseOwner Is Null
// ---------------------------------------------------------------------------

describe('FINDING-US08-06 — Fail-Closed markFinished Fencing Even When leaseOwner Is Null', () => {
  it('1. rejects markFinished without lease context when execution=worker and leaseOwner=null', async () => {
    let updateExecuted = false
    let currentStatus = 'running'

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockDb),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ execution: 'worker', leaseOwner: null }],
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          updateExecuted = true
          if (vals.status) currentStatus = vals.status as string
          return {
            where: () => ({
              returning: async () => [{ id: RUN_ID }],
            }),
          }
        },
      }),
      insert: () => ({
        values: async () => {},
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)

    await assert.rejects(
      () => store.markFinished(RUN_ID, 'failed', 'Attempt on worker run with null leaseOwner'),
      (err: unknown) => {
        assert.ok(err instanceof FencedWorkerError)
        assert.match(
          err.message,
          /Cannot mark worker-managed run .* finished without active lease context/,
        )
        return true
      },
    )

    assert.equal(updateExecuted, false, 'setStatus() update must NOT be executed')
    assert.equal(currentStatus, 'running', 'Run status must remain unchanged')
  })

  it('2. rejects markFinished without lease context on a reclaimed queued worker run', async () => {
    let updateExecuted = false
    let currentStatus = 'queued'

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockDb),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ execution: 'worker', leaseOwner: null }],
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          updateExecuted = true
          if (vals.status) currentStatus = vals.status as string
          return {
            where: () => ({
              returning: async () => [{ id: RUN_ID }],
            }),
          }
        },
      }),
      insert: () => ({
        values: async () => {},
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)

    await assert.rejects(
      () =>
        store.markFinished(
          RUN_ID,
          'failed',
          'Stale worker attempting to mark reclaimed run failed',
        ),
      (err: unknown) => {
        assert.ok(err instanceof FencedWorkerError)
        assert.match(
          err.message,
          /Cannot mark worker-managed run .* finished without active lease context/,
        )
        return true
      },
    )

    assert.equal(
      updateExecuted,
      false,
      'setStatus() update must NOT be executed on reclaimed queued run',
    )
    assert.equal(currentStatus, 'queued', 'Reclaimed run status must remain queued')
  })

  it('3. rejects markFinished without lease context when execution=worker and leaseOwner is non-null', async () => {
    let updateExecuted = false
    let currentStatus = 'running'

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockDb),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ execution: 'worker', leaseOwner: 'worker-stale' }],
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          updateExecuted = true
          if (vals.status) currentStatus = vals.status as string
          return {
            where: () => ({
              returning: async () => [{ id: RUN_ID }],
            }),
          }
        },
      }),
      insert: () => ({
        values: async () => {},
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)

    await assert.rejects(
      () => store.markFinished(RUN_ID, 'failed', 'Unfenced call attempt on active worker run'),
      (err: unknown) => {
        assert.ok(err instanceof FencedWorkerError)
        assert.match(
          err.message,
          /Cannot mark worker-managed run .* finished without active lease context/,
        )
        return true
      },
    )

    assert.equal(updateExecuted, false, 'setStatus() update must NOT be executed')
    assert.equal(currentStatus, 'running', 'Run status must remain unchanged')
  })

  it('4. permits markFinished with a valid active lease context and transitions run to terminal status', async () => {
    let updateExecuted = false
    let currentStatus = 'running'
    let auditEventType: string | undefined

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockDb),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          updateExecuted = true
          // A dead heal also reopens its findings. That write is not the run's status.
          if (
            vals.status === 'failed' ||
            vals.status === 'succeeded' ||
            vals.status === 'awaiting_hitl'
          ) {
            currentStatus = vals.status as string
          }
          return {
            where: () => ({
              returning: async () => [{ id: RUN_ID }],
            }),
          }
        },
      }),
      insert: () => ({
        values: async (vals: { eventType: string }) => {
          auditEventType = vals.eventType
        },
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)
    const validLease = makeLease({ leaseGeneration: 2 })

    await store.markFinished(RUN_ID, 'failed', 'Legitimate terminal error', validLease)

    assert.equal(updateExecuted, true, 'releaseLease update must be executed')
    assert.equal(currentStatus, 'failed', 'Run status must transition to terminal status')
    assert.equal(auditEventType, 'run.failed', 'Audit event must be recorded')
  })

  it('5. permits markFinished without lease context when execution=local', async () => {
    let updateExecuted = false
    let currentStatus = 'running'
    let auditEventType: string | undefined

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockDb),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ execution: 'local', leaseOwner: null }],
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          updateExecuted = true
          if (vals.status) currentStatus = vals.status as string
          return {
            where: () => ({
              returning: async () => [{ id: RUN_ID }],
            }),
          }
        },
      }),
      insert: () => ({
        values: async (vals: { eventType: string }) => {
          auditEventType = vals.eventType
        },
      }),
    } as unknown as Db

    const store = createRunStore(mockDb)
    await store.markFinished(RUN_ID, 'succeeded')

    assert.equal(updateExecuted, true, 'setStatus() update must be executed for local run')
    assert.equal(currentStatus, 'succeeded', 'Local run status must transition to succeeded')
    assert.equal(auditEventType, 'run.succeeded', 'Audit event must be recorded for local run')
  })
})

// ---------------------------------------------------------------------------
// 7. FINDING-US08-17: Fenced Deferral, setRunKind, and Transient Retry Safety
// ---------------------------------------------------------------------------

describe('FINDING-US08-17 — Fenced Deferral, setRunKind, and Transient Retry Safety', () => {
  type StatefulRow = {
    id: string
    execution: 'worker' | 'local'
    status: string
    kind: 'ci' | 'cd' | 'security' | 'conflict'
    version: number
    leaseOwner: string | null
    leaseToken: string | null
    leaseGeneration: number
    leasedUntil: Date | null
    heartbeatAt: Date | null
  }

  function makeStatefulDb(initial: Partial<StatefulRow> = {}) {
    const token = randomUUID()
    let row: StatefulRow = {
      id: RUN_ID,
      execution: 'worker',
      status: 'running',
      kind: 'ci',
      version: 1,
      leaseOwner: WORKER_1,
      leaseToken: token,
      leaseGeneration: 1,
      leasedUntil: new Date('2026-11-25T12:00:00Z'),
      heartbeatAt: new Date('2026-11-25T11:58:00Z'),
      ...initial,
    }
    const audits: Array<{ eventType: string; payload?: Record<string, unknown> }> = []
    let failOnAuditInsert = false
    let updateCalls = 0
    const dialect = new PgDialect()

    const mockDb = {
      transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => {
        const snapshotRow = { ...row }
        const snapshotAuditLen = audits.length
        try {
          return await cb(mockDb as unknown as Db)
        } catch (err) {
          // Simulate PostgreSQL transaction rollback
          row = snapshotRow
          audits.length = snapshotAuditLen
          throw err
        }
      },
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => [{ ...row }],
            }),
            limit: async () => [{ ...row }],
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => ({
          where: (cond: SQL) => ({
            returning: async () => {
              updateCalls += 1
              const { sql, params } = dialect.sqlToQuery(cond)

              // apply CAS mutation for acquireLease before generic single-status CAS checks
              if (sql.includes('"runs"."leased_until" IS NULL')) {
                // acquireLease
                const nowParam = params.find((p): p is Date => p instanceof Date) ?? new Date()
                const eligible =
                  row.execution === 'worker' &&
                  (row.status === 'queued' ||
                    (row.status === 'running' &&
                      (row.leasedUntil === null ||
                        row.leasedUntil.getTime() <= nowParam.getTime())))
                if (!eligible) return []
                row = {
                  ...row,
                  status: 'running',
                  leaseOwner: vals.leaseOwner as string,
                  leaseToken: vals.leaseToken as string,
                  leaseGeneration: row.leaseGeneration + 1,
                  leasedUntil: vals.leasedUntil as Date,
                  heartbeatAt: vals.heartbeatAt as Date,
                  version: row.version + 1,
                }
                return [{ id: row.id, leaseGeneration: row.leaseGeneration }]
              }

              // Enforce CAS predicates encoded in SQL for releaseLease / deferRun / setRunKind
              if (sql.includes('"runs"."version" =') && !params.includes(row.version)) return []
              if (sql.includes('"runs"."lease_token" =') && !params.includes(row.leaseToken))
                return []
              if (sql.includes('"runs"."lease_owner" =') && !params.includes(row.leaseOwner))
                return []
              if (
                sql.includes('"runs"."lease_generation" =') &&
                !params.includes(row.leaseGeneration)
              ) {
                return []
              }
              if (sql.includes('"runs"."status" =') && !params.includes(row.status)) {
                return []
              }

              row = {
                ...row,
                status: (vals.status as string | undefined) ?? row.status,
                kind: (vals.kind as StatefulRow['kind'] | undefined) ?? row.kind,
                leaseOwner:
                  vals.leaseOwner !== undefined
                    ? (vals.leaseOwner as string | null)
                    : row.leaseOwner,
                leaseToken:
                  vals.leaseToken !== undefined
                    ? (vals.leaseToken as string | null)
                    : row.leaseToken,
                leasedUntil:
                  vals.leasedUntil !== undefined
                    ? (vals.leasedUntil as Date | null)
                    : row.leasedUntil,
                heartbeatAt:
                  vals.heartbeatAt !== undefined
                    ? (vals.heartbeatAt as Date | null)
                    : row.heartbeatAt,
                version: row.version + 1,
              }
              return [{ id: row.id }]
            },
          }),
        }),
      }),
      insert: () => ({
        values: async (v: { eventType: string; payload?: Record<string, unknown> }) => {
          if (failOnAuditInsert) throw new Error('Simulated audit failure')
          audits.push(v)
        },
      }),
    } as unknown as Db

    const activeLease = (): WorkerLeaseContext => ({
      runId: RUN_ID,
      workerId: row.leaseOwner ?? WORKER_1,
      leaseToken: row.leaseToken ?? token,
      leaseGeneration: row.leaseGeneration,
      leasedUntil: row.leasedUntil ?? new Date('2026-11-25T12:00:00Z'),
    })

    return {
      db: mockDb,
      getRow: () => row,
      mutateRow: (patch: Partial<StatefulRow>) => {
        row = { ...row, ...patch }
      },
      getAudits: () => audits,
      getUpdateCalls: () => updateCalls,
      setFailOnAuditInsert: (v: boolean) => {
        failOnAuditInsert = v
      },
      activeLease,
    }
  }

  const now = new Date('2026-11-25T11:59:00Z')
  const resumeAt = new Date('2026-11-25T12:30:00Z')
  const deferral = { provider: 'openai', resumeAt, reason: 'Rate limit exceeded' }

  describe('Deferral fencing (deferRun)', () => {
    it('11/17. valid worker lease defers run cleanly, clears lease, increments version, and writes audit atomically', async () => {
      const h = makeStatefulDb()
      const ok = await deferRun(h.db, RUN_ID, deferral, h.activeLease(), { now })
      assert.equal(ok, true)
      assert.equal(h.getRow().status, 'queued')
      assert.equal(h.getRow().leaseOwner, null)
      assert.equal(h.getRow().leaseToken, null)
      assert.equal(h.getRow().leasedUntil, null)
      assert.equal(h.getRow().heartbeatAt, null)
      assert.equal(h.getRow().version, 2)
      assert.equal(h.getAudits().length, 1)
      assert.equal(h.getAudits()[0]?.eventType, 'run.limited')
    })

    it('12. rejects worker deferral when lease context is missing without mutating run', async () => {
      const h = makeStatefulDb()
      await assert.rejects(
        () => deferRun(h.db, RUN_ID, deferral, undefined, { now }),
        MissingWorkerLeaseError,
      )
      assert.equal(h.getRow().status, 'running')
      assert.equal(h.getUpdateCalls(), 0)
      assert.equal(h.getAudits().length, 0)
    })

    it('13. rejects expired worker lease on deferRun', async () => {
      const h = makeStatefulDb({ leasedUntil: new Date('2026-11-25T11:58:00Z') })
      await assert.rejects(
        () => deferRun(h.db, RUN_ID, deferral, h.activeLease(), { now }),
        FencedWorkerError,
      )
      assert.equal(h.getRow().status, 'running')
      assert.equal(h.getAudits().length, 0)
    })

    it('14/15. rejects stale generation and wrong lease token / owner on deferRun', async () => {
      const h = makeStatefulDb({ leaseGeneration: 2 })
      const staleGenLease = { ...h.activeLease(), leaseGeneration: 1 }
      await assert.rejects(
        () => deferRun(h.db, RUN_ID, deferral, staleGenLease, { now }),
        FencedWorkerError,
      )
      const wrongTokenLease = { ...h.activeLease(), leaseToken: randomUUID() }
      await assert.rejects(
        () => deferRun(h.db, RUN_ID, deferral, wrongTokenLease, { now }),
        FencedWorkerError,
      )
      const wrongOwnerLease = { ...h.activeLease(), workerId: 'worker-other' }
      await assert.rejects(
        () => deferRun(h.db, RUN_ID, deferral, wrongOwnerLease, { now }),
        FencedWorkerError,
      )
      assert.equal(h.getRow().status, 'running')
      assert.equal(h.getRow().leaseGeneration, 2)
      assert.equal(h.getAudits().length, 0)
    })

    it('16. stale deferral cannot overwrite newer terminal or running state and stopped run returns false', async () => {
      const h = makeStatefulDb({ status: 'succeeded', leaseOwner: null, leaseToken: null })
      await assert.rejects(
        () => deferRun(h.db, RUN_ID, deferral, makeLease(), { now }),
        FencedWorkerError,
      )
      assert.equal(h.getRow().status, 'succeeded')

      const aborted = makeStatefulDb({ status: 'aborted' })
      const ok = await deferRun(aborted.db, RUN_ID, deferral, aborted.activeLease(), { now })
      assert.equal(ok, false)
      assert.equal(aborted.getRow().status, 'aborted')
      assert.equal(aborted.getAudits().length, 0)
    })

    it('18. rolls back deferral mutation if audit insert fails atomically', async () => {
      const h = makeStatefulDb()
      h.setFailOnAuditInsert(true)
      await assert.rejects(() => deferRun(h.db, RUN_ID, deferral, h.activeLease(), { now }))
      assert.equal(h.getRow().status, 'running')
      assert.ok(h.getRow().leaseToken)
      assert.equal(h.getRow().version, 1)
    })

    it('22a. permits local execution deferral without a worker lease', async () => {
      const h = makeStatefulDb({
        execution: 'local',
        leaseOwner: null,
        leaseToken: null,
        leaseGeneration: 0,
        leasedUntil: null,
      })
      const ok = await deferRun(
        h.db,
        RUN_ID,
        { provider: null, resumeAt, reason: 'Docker unavailable' },
        undefined,
        { now },
      )
      assert.equal(ok, true)
      assert.equal(h.getRow().status, 'queued')
      assert.equal(h.getAudits()[0]?.eventType, 'run.sandbox_unavailable')
    })
  })

  describe('Run kind fencing (setRunKind)', () => {
    it('19. rejects worker-owned setRunKind without a lease context', async () => {
      const h = makeStatefulDb()
      await assert.rejects(
        () => setRunKind(h.db, RUN_ID, 'cd', undefined, { now }),
        MissingWorkerLeaseError,
      )
      assert.equal(h.getRow().kind, 'ci')
      assert.equal(h.getUpdateCalls(), 0)
      assert.equal(h.getAudits().length, 0)
    })

    it('20. valid worker lease updates run kind, increments version, and audits atomically', async () => {
      const h = makeStatefulDb()
      await setRunKind(h.db, RUN_ID, 'cd', h.activeLease(), { now })
      assert.equal(h.getRow().kind, 'cd')
      assert.equal(h.getRow().version, 2)
      assert.equal(h.getAudits().length, 1)
      assert.equal(h.getAudits()[0]?.eventType, 'run.kind_updated')
      assert.deepEqual(h.getAudits()[0]?.payload, { previousKind: 'ci', kind: 'cd' })
    })

    it('21. stale lease rejected by setRunKind (wrong token, stale generation, expired)', async () => {
      const h = makeStatefulDb({ leaseGeneration: 3 })
      await assert.rejects(
        () => setRunKind(h.db, RUN_ID, 'cd', { ...h.activeLease(), leaseGeneration: 2 }, { now }),
        FencedWorkerError,
      )
      await assert.rejects(
        () =>
          setRunKind(h.db, RUN_ID, 'cd', { ...h.activeLease(), leaseToken: randomUUID() }, { now }),
        FencedWorkerError,
      )
      h.mutateRow({ leasedUntil: new Date('2026-11-25T11:58:00Z') })
      await assert.rejects(
        () => setRunKind(h.db, RUN_ID, 'cd', h.activeLease(), { now }),
        FencedWorkerError,
      )
      assert.equal(h.getRow().kind, 'ci')
      assert.equal(h.getAudits().length, 0)
    })

    it('22b. permits local execution setRunKind without a worker lease', async () => {
      const h = makeStatefulDb({
        execution: 'local',
        leaseOwner: null,
        leaseToken: null,
        leaseGeneration: 0,
        leasedUntil: null,
      })
      const store = createRunStore(h.db)
      await store.setRunKind?.(RUN_ID, 'conflict')
      assert.equal(h.getRow().kind, 'conflict')
      assert.equal(h.getAudits()[0]?.eventType, 'run.kind_updated')
    })
  })

  describe('graphStep transient retry, release failure, and deferral fencing', () => {
    const retryDummyGit = {
      fetch: async () => {},
      checkout: async () => {},
      applyPatch: async () => {},
      commit: async () => {},
      push: async () => 'sha-head',
      openPr: async () => ({ number: 1, url: 'https://example.com' }),
      mergePr: async () => {},
      getFailureLogs: async () => 'failing test logs',
      readFile: async () => null,
      resetToBase: async () => {},
      listFiles: async () => [],
      search: async () => '',
      conflictStillActive: async () => false,
    } as GitProvider

    const retryDummySandbox = {
      runValidation: async () => ({ verdict: 'pass' as const, commands: [], output: '' }),
    } as SandboxProvider

    const baseRun: HealRun = {
      runId: RUN_ID,
      baseSha: 'sha-base',
      repositoryId: 'repo-1',
      owner: 'org',
      name: 'repo',
      defaultBranch: 'main',
      installationId: '123',
      execution: 'worker',
    }

    it('23/24. transient failure releases current lease to queued before rethrowing and retry reacquires safely', async () => {
      const h = makeStatefulDb({
        status: 'queued',
        leaseOwner: null,
        leaseToken: null,
        leaseGeneration: 0,
        leasedUntil: null,
      })
      const store = createRunStore(h.db)
      let fetchCount = 0
      const retryGit: GitProvider = {
        ...retryDummyGit,
        fetch: async () => {
          fetchCount += 1
          if (fetchCount === 1) throw new Error('transient network timeout')
        },
      }
      const attemptFailures: number[] = []
      const acquiredLeases: WorkerLeaseContext[] = []
      const finished: string[] = []

      const testDeps: GraphStepDependencies = {
        loadRun: async () => baseRun,
        workerId: WORKER_1,
        acquireLease: async (id, wId, opts) => {
          const lease = await acquireLease(h.db, id, wId, opts)
          if (lease) acquiredLeases.push(lease)
          return lease
        },
        releaseLease: (ctx, opts) => releaseLease(h.db, ctx, opts),
        markRunning: store.markRunning,
        markFinished: async (id, status, reason, ctx) => {
          finished.push(status)
          await store.markFinished(id, status, reason, ctx)
        },
        recordAttemptFailure: async (_id, attempt) => {
          attemptFailures.push(attempt)
        },
        createTools: () => ({
          git: retryGit,
          sandbox: retryDummySandbox,
          recorder: createMemoryRecorder(),
        }),
        repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
      }

      // Attempt 1 fails transiently -> releases lease cleanly back to queued before throwing
      await assert.rejects(
        () =>
          graphStep(
            { runId: RUN_ID },
            {
              logger: { info: () => {}, warn: () => {}, error: () => {} },
              job: { attempts: 1, max_attempts: 3 },
            },
            testDeps,
          ),
        /transient network timeout/,
      )
      assert.equal(h.getRow().status, 'queued')
      assert.equal(h.getRow().leaseOwner, null)
      assert.equal(h.getRow().leaseToken, null)
      assert.deepEqual(attemptFailures, [1])

      // Simulate duplicate retry while another worker holds an active unexpired lease -> skipped!
      const worker2Lease = await acquireLease(h.db, RUN_ID, 'worker-2')
      assert.ok(worker2Lease)
      await graphStep(
        { runId: RUN_ID },
        {
          logger: { info: () => {}, warn: () => {}, error: () => {} },
          job: { attempts: 2, max_attempts: 3 },
        },
        testDeps,
      )
      // Worker 2's active lease was NEVER stolen, and retry did not run graph a second time
      assert.equal(h.getRow().leaseOwner, 'worker-2')
      assert.equal(h.getRow().leaseGeneration, 2)
      assert.equal(fetchCount, 1)

      // Once Worker 2 releases its lease to queued, retry Attempt 2 reacquires cleanly and succeeds
      assert.equal(await releaseLease(h.db, worker2Lease, { nextStatus: 'queued' }), true)
      await graphStep(
        { runId: RUN_ID },
        {
          logger: { info: () => {}, warn: () => {}, error: () => {} },
          job: { attempts: 2, max_attempts: 3 },
        },
        testDeps,
      )
      assert.equal(h.getRow().status, 'succeeded')
      assert.equal(h.getRow().leaseGeneration, 3)
      assert.deepEqual(finished, ['succeeded'])
    })

    it('25. loss of lease before release (returns false) aborts cleanly without rethrowing or mutating', async () => {
      let attemptFailureRecorded = false
      let markFinishedCalled = false
      let warned = false
      const lease1 = makeLease({ leaseGeneration: 1 })

      const testDeps: GraphStepDependencies = {
        loadRun: async () => baseRun,
        acquireLease: async () => lease1,
        releaseLease: async () => false, // Lease was superseded meanwhile
        markRunning: async () => true,
        markFinished: async () => {
          markFinishedCalled = true
        },
        recordAttemptFailure: async () => {
          attemptFailureRecorded = true
        },
        createTools: () => ({
          git: {
            ...retryDummyGit,
            fetch: async () => {
              throw new Error('transient error after lease loss')
            },
          },
          sandbox: retryDummySandbox,
          recorder: createMemoryRecorder(),
        }),
        repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
      }

      // Resolves cleanly rather than throwing into Graphile retry for a superseded worker
      await graphStep(
        { runId: RUN_ID },
        {
          logger: {
            info: () => {},
            warn: () => {
              warned = true
            },
            error: () => {},
          },
          job: { attempts: 1, max_attempts: 3 },
        },
        testDeps,
      )

      assert.equal(warned, true)
      assert.equal(attemptFailureRecorded, false)
      assert.equal(markFinishedCalled, false)
    })

    it('25b/26. error during releaseLease logs warning without clearing active lease protection, and terminal failure marks failed with lease', async () => {
      const h = makeStatefulDb({
        status: 'queued',
        leaseOwner: null,
        leaseToken: null,
        leaseGeneration: 0,
        leasedUntil: null,
      })
      const store = createRunStore(h.db)
      let warned = false
      const attemptFailures: number[] = []

      const testDeps: GraphStepDependencies = {
        loadRun: async () => baseRun,
        workerId: WORKER_1,
        acquireLease: (id, wId, opts) => acquireLease(h.db, id, wId, opts),
        releaseLease: async () => {
          throw new Error('transient db glitch')
        },
        markRunning: store.markRunning,
        markFinished: store.markFinished,
        recordAttemptFailure: async (_id, attempt) => {
          attemptFailures.push(attempt)
        },
        createTools: () => ({
          git: {
            ...retryDummyGit,
            fetch: async () => {
              throw new Error('git network error')
            },
          },
          sandbox: retryDummySandbox,
          recorder: createMemoryRecorder(),
        }),
        repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
      }

      // Non-terminal error with releaseLease throwing still logs & rethrows safely; active unexpired lease stays protected
      await assert.rejects(
        () =>
          graphStep(
            { runId: RUN_ID },
            {
              logger: {
                info: () => {},
                warn: () => {
                  warned = true
                },
                error: () => {},
              },
              job: { attempts: 1, max_attempts: 2 },
            },
            testDeps,
          ),
        /git network error/,
      )
      assert.equal(warned, true)
      assert.deepEqual(attemptFailures, [1])
      assert.equal(h.getRow().status, 'running')
      // Even with retry=true, another worker cannot steal this unexpired lease!
      assert.equal(await acquireLease(h.db, RUN_ID, 'worker-2', { retry: true }), null)

      // Expire lease -> retry reclaims on last attempt and finishes cleanly as failed
      h.mutateRow({ leasedUntil: new Date(Date.now() - 10_000) })
      await assert.rejects(
        () =>
          graphStep(
            { runId: RUN_ID },
            {
              logger: { info: () => {}, warn: () => {}, error: () => {} },
              job: { attempts: 2, max_attempts: 2 },
            },
            testDeps,
          ),
        /git network error/,
      )
      assert.equal(h.getRow().status, 'failed')
      assert.equal(h.getRow().leaseToken, null)
    })

    it('graphStep passes activeLease into deferRun and setRunKind, and aborts cleanly if deferRun throws FencedWorkerError', async () => {
      const activeLease = makeLease({ leaseGeneration: 4 })
      let receivedDeferLease: WorkerLeaseContext | undefined
      let receivedKindLease: WorkerLeaseContext | undefined
      let addJobCalled = false
      let markFinishedCalled = false
      let warned = false

      const testDeps: GraphStepDependencies = {
        loadRun: async () => baseRun,
        acquireLease: async () => activeLease,
        markRunning: async () => true,
        setRunKind: async (_id, _kind, ctx) => {
          receivedKindLease = ctx
        },
        deferRun: async (_id, _def, ctx) => {
          receivedDeferLease = ctx
          throw new FencedWorkerError('superseded during deferral')
        },
        markFinished: async () => {
          markFinishedCalled = true
        },
        createTools: () => ({
          git: {
            ...retryDummyGit,
            fetch: async () => {},
            getFailureLogs: async () => 'deploy failed logs',
          },
          sandbox: {
            runValidation: async () => ({
              verdict: 'error' as const,
              commands: ['test'],
              output: 'docker could not get the sandbox image',
            }),
            failedChecks: async () => ({
              commands: [{ script: 'deploy', command: 'deploy', workdir: '.' }],
              blocked: [],
              isDeploy: true,
              environment: 'production',
              installFailed: false,
              unreadable: false,
            }),
          },
          recorder: createMemoryRecorder(),
        }),
        repairOptions: {
          chatModel: new ScriptedDeepModel([finalRepair()]),
          model: 'gpt-4o',
        },
      }

      await graphStep(
        { runId: RUN_ID },
        {
          logger: {
            info: () => {},
            warn: () => {
              warned = true
            },
            error: () => {},
          },
          addJob: async () => {
            addJobCalled = true
          },
        },
        testDeps,
      )

      assert.deepEqual(receivedKindLease, activeLease)
      assert.deepEqual(receivedDeferLease, activeLease)
      assert.equal(addJobCalled, false, 'Must not schedule deferred job after FencedWorkerError')
      assert.equal(
        markFinishedCalled,
        false,
        'Must not fail run after FencedWorkerError in deferHeal',
      )
      assert.equal(warned, true)
    })

    it('FINDING-US08-18 + US08-17: transient findPr error in openPrNode releases lease for retry without commit, push, or permanent failure', async () => {
      const h = makeStatefulDb({
        status: 'queued',
        leaseOwner: null,
        leaseToken: null,
        leaseGeneration: 0,
        leasedUntil: null,
      })
      const store = createRunStore(h.db)
      let commitCalls = 0
      let pushCalls = 0
      let openPrCalls = 0
      let markFinishedCalls = 0
      const attemptFailures: number[] = []
      const transientErr = Object.assign(new Error('GitHub 503 during PR lookup'), {
        name: 'GitHubApiError',
        status: 503,
      })

      const testDeps: GraphStepDependencies = {
        loadRun: async () => baseRun,
        workerId: WORKER_1,
        acquireLease: (id, wId, opts) => acquireLease(h.db, id, wId, opts),
        releaseLease: (ctx, opts) => releaseLease(h.db, ctx, opts),
        markRunning: store.markRunning,
        markFinished: async () => {
          markFinishedCalls += 1
        },
        recordAttemptFailure: async (_id, attempt) => {
          attemptFailures.push(attempt)
        },
        createTools: () => ({
          git: {
            ...retryDummyGit,
            findPr: async () => {
              throw transientErr
            },
            commit: async () => {
              commitCalls += 1
            },
            push: async () => {
              pushCalls += 1
              return 'head-sha'
            },
            openPr: async () => {
              openPrCalls += 1
              return { number: 1, url: 'https://github.com/org/repo/pull/1' }
            },
          },
          sandbox: retryDummySandbox,
          recorder: createMemoryRecorder(),
        }),
        repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
      }

      await assert.rejects(
        () =>
          graphStep(
            { runId: RUN_ID },
            {
              logger: { info: () => {}, warn: () => {}, error: () => {} },
              job: { attempts: 1, max_attempts: 3 },
            },
            testDeps,
          ),
        (err) => err === transientErr,
      )

      assert.equal(commitCalls, 0)
      assert.equal(pushCalls, 0)
      assert.equal(openPrCalls, 0)
      assert.equal(markFinishedCalls, 0)
      assert.deepEqual(attemptFailures, [1])
      assert.equal(h.getRow().status, 'queued')
      assert.equal(h.getRow().leaseToken, null)
    })
  })
})
