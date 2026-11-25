import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { type Db, runs } from '../../server/db/client.ts'
import { createPostgresRecorder } from '../../server/worker/recorder.ts'
import {
  FencedWorkerError,
  MissingWorkerLeaseError,
  reclaimExpiredLeases,
  renewLease,
  type HealRun,
  type WorkerLeaseContext,
  createRunStore,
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
          statusUpdated = vals.status as string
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
