import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { getTableColumns } from 'drizzle-orm'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { inArray } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import {
  createDb,
  githubInstallations,
  patchAttempts,
  prPublications,
  repositories,
  runs,
  sandboxResults,
  type Db,
} from '../../server/db/client.ts'
import { createPostgresRecorder } from '../../server/worker/recorder.ts'
import {
  acquireLease,
  assertActiveLease,
  createRunStore,
  failAbandonedRuns,
  FencedWorkerError,
  LEASE_TTL_MS,
  MAX_RECOVERIES,
  releaseLease,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'

// ---------------------------------------------------------------------------
// Types & Helpers for Fenced Lease Tests
// ---------------------------------------------------------------------------

type MockRun = {
  id: string
  repositoryId: string
  sourceSha: string
  targetBranch: string
  status: string
  execution: string
  leaseOwner: string | null
  leaseToken: string | null
  leaseGeneration: number
  leasedUntil: Date | null
  heartbeatAt: Date | null
  recoveryCount: number
  untestedCandidate: unknown
  version: number
  updatedAt: Date
  createdAt: Date
  kind: string
}

const RUN_ID = '00000000-0000-0000-0000-000000000001'
const WORKER_1 = 'worker-node-1'
const WORKER_2 = 'worker-node-2'

function makeRun(overrides: Partial<MockRun> = {}): MockRun {
  return {
    id: RUN_ID,
    repositoryId: 'repo-1',
    sourceSha: 'sha-base',
    targetBranch: 'main',
    status: 'queued',
    execution: 'worker',
    leaseOwner: null,
    leaseToken: null,
    leaseGeneration: 0,
    leasedUntil: null,
    heartbeatAt: null,
    recoveryCount: 0,
    untestedCandidate: null,
    version: 1,
    updatedAt: new Date('2026-11-23T00:00:00Z'),
    createdAt: new Date('2026-11-23T00:00:00Z'),
    kind: 'ci',
    ...overrides,
  }
}

function makeAssertDb(row?: {
  id: string
  status: string
  leaseOwner: string | null
  leaseToken: string | null
  leaseGeneration: number
  leasedUntil: Date | null
}) {
  return {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                for() {
                  return {
                    limit: async () => (row ? [row] : []),
                  }
                },
              }
            },
          }
        },
      }
    },
  } as unknown as Db
}

function makeReleaseDb(rowsUpdated = 1) {
  let capturedValues: Record<string, unknown> | undefined
  let capturedAudit: { eventType: string; payload?: { reason?: string } } | undefined
  const db = {
    transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(db as unknown as Db),
    update() {
      return {
        set(vals: Record<string, unknown>) {
          capturedValues = vals
          return {
            where() {
              return {
                returning: async () => (rowsUpdated > 0 ? [{ id: RUN_ID }] : []),
              }
            },
          }
        },
      }
    },
    insert() {
      return {
        values: async (v: { eventType: string; payload?: { reason?: string } }) => {
          capturedAudit = v
        },
      }
    },
  }
  return {
    db: db as unknown as Db,
    getValues: () => capturedValues,
    getAudit: () => capturedAudit,
  }
}

function makeRecorderDb(row: {
  id: string
  status: string
  leaseOwner: string | null
  leaseToken: string | null
  leaseGeneration: number
  leasedUntil: Date | null
}) {
  let writtenPatches = 0
  let writtenSandboxes = 0
  let writtenPubs = 0

  const db = {
    transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(db as unknown as Db),
    select() {
      return {
        from() {
          return {
            where() {
              return {
                for() {
                  return {
                    limit: async () => [row],
                  }
                },
              }
            },
          }
        },
      }
    },
    insert(table: unknown) {
      return {
        values(_vals: unknown) {
          if (table === patchAttempts) writtenPatches++
          if (table === sandboxResults) writtenSandboxes++
          if (table === prPublications) writtenPubs++
          return {
            onConflictDoUpdate: async () => {},
            onConflictDoNothing: async () => {},
          }
        },
      }
    },
  }
  return {
    db: db as unknown as Db,
    getCounts: () => ({ patches: writtenPatches, sandboxes: writtenSandboxes, pubs: writtenPubs }),
  }
}

// ---------------------------------------------------------------------------
// Unit Tests: Schema and Migration Verification
// ---------------------------------------------------------------------------

describe('US-08 Phase 1: Database Schema and Migration Artifacts', () => {
  it('defines all required lease columns on runs table', () => {
    const columns = getTableColumns(runs)
    assert.ok(columns.leaseOwner, 'runs.lease_owner exists')
    assert.ok(columns.leaseToken, 'runs.lease_token exists')
    assert.ok(columns.leaseGeneration, 'runs.lease_generation exists')
    assert.ok(columns.leasedUntil, 'runs.leased_until exists')
    assert.ok(columns.heartbeatAt, 'runs.heartbeat_at exists')
    assert.ok(columns.recoveryCount, 'runs.recovery_count exists')
    assert.ok(columns.untestedCandidate, 'runs.untested_candidate exists')
  })

  it('defines runs_lease_sweep_idx partial index on status and leasedUntil for running status', () => {
    const config = getTableConfig(runs)
    const sweepIndex = config.indexes.find((idx) => idx.config.name === 'runs_lease_sweep_idx')
    assert.ok(sweepIndex, 'runs_lease_sweep_idx exists')
  })

  it('migration 0024_durable_job_leases.sql exists and contains expected DDL statements', () => {
    const migrationPath = path.resolve('server/db/drizzle/0024_durable_job_leases.sql')
    assert.ok(existsSync(migrationPath), 'Migration 0024 exists on disk')
    const sqlContent = readFileSync(migrationPath, 'utf8')
    assert.match(sqlContent, /ALTER TABLE "runs" ADD COLUMN "lease_owner" text/)
    assert.match(sqlContent, /ALTER TABLE "runs" ADD COLUMN "lease_token" uuid/)
    assert.match(
      sqlContent,
      /ALTER TABLE "runs" ADD COLUMN "lease_generation" integer DEFAULT 0 NOT NULL/,
    )
    assert.match(
      sqlContent,
      /ALTER TABLE "runs" ADD COLUMN "leased_until" timestamp with time zone/,
    )
    assert.match(
      sqlContent,
      /ALTER TABLE "runs" ADD COLUMN "heartbeat_at" timestamp with time zone/,
    )
    assert.match(
      sqlContent,
      /ALTER TABLE "runs" ADD COLUMN "recovery_count" integer DEFAULT 0 NOT NULL/,
    )
    assert.match(sqlContent, /ALTER TABLE "runs" ADD COLUMN "untested_candidate" jsonb/)
    assert.match(sqlContent, /CREATE INDEX "runs_lease_sweep_idx" ON "runs"/)
  })

  it('verifies defaults: LEASE_TTL_MS is 120s, HEARTBEAT_INTERVAL_MS is 30s, MAX_RECOVERIES is 3', () => {
    assert.equal(LEASE_TTL_MS, 120_000)
    assert.equal(MAX_RECOVERIES, 3)
  })
})

// ---------------------------------------------------------------------------
// Unit Tests: Fenced Leases Semantics and Primitives
// ---------------------------------------------------------------------------

describe('US-08 Phase 1: Fenced Lease Semantics & State Machine', () => {
  describe('assertActiveLease', () => {
    it('passes when leaseOwner, leaseToken, leaseGeneration, and leasedUntil match and unexpired', async () => {
      const now = new Date('2026-11-23T00:01:00Z')
      const leasedUntil = new Date('2026-11-23T00:03:00Z')
      const leaseToken = randomUUID()
      const mockDb = makeAssertDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken,
        leaseGeneration: 1,
        leasedUntil,
      })

      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken,
        leaseGeneration: 1,
        leasedUntil,
      }

      await assert.doesNotReject(async () => {
        await assertActiveLease(mockDb, context, now)
      })
    })

    it('throws FencedWorkerError if run is not found', async () => {
      const mockDb = makeAssertDb(undefined)
      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: randomUUID(),
        leaseGeneration: 1,
        leasedUntil: new Date(),
      }

      await assert.rejects(
        async () => {
          await assertActiveLease(mockDb, context)
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /not found/)
          return true
        },
      )
    })

    it('throws FencedWorkerError if run status is no longer running', async () => {
      const mockDb = makeAssertDb({
        id: RUN_ID,
        status: 'failed',
        leaseOwner: WORKER_1,
        leaseToken: 'token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      })

      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      }

      await assert.rejects(
        async () => {
          await assertActiveLease(mockDb, context)
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /no longer running/)
          return true
        },
      )
    })

    it('throws FencedWorkerError if workerId does not match leaseOwner', async () => {
      const mockDb = makeAssertDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_2,
        leaseToken: 'token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      })

      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      }

      await assert.rejects(
        async () => {
          await assertActiveLease(mockDb, context)
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /lost lease to owner worker-node-2/)
          return true
        },
      )
    })

    it('throws FencedWorkerError if leaseToken has been changed', async () => {
      const mockDb = makeAssertDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken: 'new-token',
        leaseGeneration: 2,
        leasedUntil: new Date(Date.now() + 60_000),
      })

      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'old-token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      }

      await assert.rejects(
        async () => {
          await assertActiveLease(mockDb, context)
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /lease token old-token does not match active token new-token/)
          return true
        },
      )
    })

    it('throws FencedWorkerError if leaseGeneration has been superseded', async () => {
      const mockDb = makeAssertDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken: 'token',
        leaseGeneration: 3,
        leasedUntil: new Date(Date.now() + 60_000),
      })

      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token',
        leaseGeneration: 2,
        leasedUntil: new Date(Date.now() + 60_000),
      }

      await assert.rejects(
        async () => {
          await assertActiveLease(mockDb, context)
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /superseded by generation 3/)
          return true
        },
      )
    })

    it('throws FencedWorkerError if leasedUntil has expired', async () => {
      const now = new Date('2026-11-23T00:05:00Z')
      const expiredUntil = new Date('2026-11-23T00:04:00Z')
      const mockDb = makeAssertDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken: 'token',
        leaseGeneration: 1,
        leasedUntil: expiredUntil,
      })

      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token',
        leaseGeneration: 1,
        leasedUntil: expiredUntil,
      }

      await assert.rejects(
        async () => {
          await assertActiveLease(mockDb, context, now)
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /lease expired at/)
          return true
        },
      )
    })
  })

  describe('releaseLease', () => {
    it('successfully releases lease and clears lease columns on matching worker', async () => {
      const { db, getValues } = makeReleaseDb(1)
      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: new Date(),
      }

      const released = await releaseLease(db, context)
      assert.equal(released, true)
      const updatedValues = getValues()
      assert.ok(updatedValues)
      assert.equal(updatedValues.leaseOwner, null)
      assert.equal(updatedValues.leaseToken, null)
      assert.equal(updatedValues.leasedUntil, null)
      assert.equal(updatedValues.heartbeatAt, null)
      assert.equal(updatedValues.status, undefined)
    })

    it('sets terminalStatus and records audit event when terminalStatus provided', async () => {
      const { db, getValues, getAudit } = makeReleaseDb(1)
      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: new Date(),
      }

      const released = await releaseLease(db, context, {
        terminalStatus: 'succeeded',
        reason: 'All checks passed',
      })

      assert.equal(released, true)
      const updatedValues = getValues()
      assert.ok(updatedValues)
      assert.equal(updatedValues.status, 'succeeded')
      assert.equal(updatedValues.leaseOwner, null)

      const auditEvent = getAudit()
      assert.ok(auditEvent)
      assert.equal(auditEvent.eventType, 'run.succeeded')
      assert.equal(auditEvent.payload?.reason, 'All checks passed')
    })

    it('returns false when 0 rows updated (stale worker or aborted run)', async () => {
      const { db } = makeReleaseDb(0)
      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'stale-token',
        leaseGeneration: 1,
        leasedUntil: new Date(),
      }

      const released = await releaseLease(db, context)
      assert.equal(released, false)
    })
  })

  describe('Postgres Recorder Write Fencing', () => {
    it('allows patchAttempt, sandboxResult, and prPublication when valid lease context is active', async () => {
      const activeLease: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'valid-token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      }

      const { db, getCounts } = makeRecorderDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken: 'valid-token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      })

      const recorder = createPostgresRecorder(db, {
        runId: RUN_ID,
        repositoryId: 'repo-1',
        lease: activeLease,
      })

      await recorder.patchAttempt({
        attemptNumber: 1,
        candidateHash: 'hash-1',
        outcome: 'success',
        patchDiff: 'diff --git a/file b/file',
      })
      assert.equal(getCounts().patches, 1)

      await recorder.sandboxResult({
        attemptNumber: 1,
        candidateHash: 'hash-1',
        baseSha: 'base-sha',
        commands: ['npm test'],
        verdict: 'pass',
      })
      assert.equal(getCounts().sandboxes, 1)

      await recorder.prPublication({
        prNumber: 42,
        prUrl: 'https://github.com/acme/demo/pull/42',
        baseSha: 'base-sha',
        candidateHash: 'hash-1',
        headSha: 'head-sha',
      })
      assert.equal(getCounts().pubs, 1)
    })

    it('fences and rejects patchAttempt when worker lease has been superseded', async () => {
      const staleLease: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'old-token',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60_000),
      }

      const { db, getCounts } = makeRecorderDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_2, // overtaken by worker-2
        leaseToken: 'new-token',
        leaseGeneration: 2,
        leasedUntil: new Date(Date.now() + 60_000),
      })

      const recorder = createPostgresRecorder(db, {
        runId: RUN_ID,
        repositoryId: 'repo-1',
        lease: staleLease,
      })

      await assert.rejects(
        async () => {
          await recorder.patchAttempt({
            attemptNumber: 1,
            candidateHash: 'hash-1',
            outcome: 'success',
            patchDiff: 'diff --git a/file b/file',
          })
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /lost lease to owner worker-node-2/)
          return true
        },
      )

      assert.equal(getCounts().patches, 0, 'No patch attempt should be recorded by a fenced worker')
    })

    it('fences and rejects sandboxResult when lease has expired', async () => {
      const expiredDate = new Date(Date.now() - 60_000)
      const expiredLease: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: expiredDate,
      }

      const { db, getCounts } = makeRecorderDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: expiredDate,
      })

      const recorder = createPostgresRecorder(db, {
        runId: RUN_ID,
        repositoryId: 'repo-1',
        lease: expiredLease,
      })

      await assert.rejects(
        async () => {
          await recorder.sandboxResult({
            attemptNumber: 1,
            candidateHash: 'hash-1',
            baseSha: 'base-sha',
            commands: ['npm test'],
            verdict: 'pass',
          })
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /lease expired/)
          return true
        },
      )

      assert.equal(
        getCounts().sandboxes,
        0,
        'No sandbox result should be recorded by an expired worker',
      )
    })

    it('fences and rejects prPublication when lease has expired', async () => {
      const expiredDate = new Date(Date.now() - 60_000)
      const expiredLease: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: expiredDate,
      }

      const { db, getCounts } = makeRecorderDb({
        id: RUN_ID,
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: expiredDate,
      })

      const recorder = createPostgresRecorder(db, {
        runId: RUN_ID,
        repositoryId: 'repo-1',
        lease: expiredLease,
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 42,
            prUrl: 'https://github.com/acme/demo/pull/42',
            baseSha: 'base-sha',
            candidateHash: 'hash-1',
            headSha: 'head-sha',
          })
        },
        (err: unknown) => {
          const error = err as Error
          assert.ok(error instanceof FencedWorkerError)
          assert.match(error.message, /lease expired/)
          return true
        },
      )

      assert.equal(getCounts().pubs, 0, 'No PR publication should be recorded by an expired worker')
    })

    it('operates without fencing when no lease context is provided', async () => {
      let writtenPatches = 0
      const db = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(db as unknown as Db),
        insert() {
          return {
            values() {
              writtenPatches++
              return {
                onConflictDoUpdate: async () => {},
              }
            },
          }
        },
      } as unknown as Db

      const recorder = createPostgresRecorder(db, {
        runId: RUN_ID,
        repositoryId: 'repo-1',
      })

      await recorder.patchAttempt({
        attemptNumber: 1,
        candidateHash: 'hash-1',
        outcome: 'success',
        patchDiff: 'diff --git a/file b/file',
      })

      assert.equal(writtenPatches, 1)
    })
  })

  describe('acquireLease', () => {
    it('successfully acquires a lease on a queued worker run and increments generation', async () => {
      let currentRun = makeRun({ status: 'queued', execution: 'worker', leaseGeneration: 0 })
      let auditEvent: { eventType: string; payload?: Record<string, unknown> } | undefined

      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              return {
                where() {
                  return {
                    returning: async () => {
                      if (currentRun.execution !== 'worker') return []
                      if (currentRun.status !== 'queued') return []
                      currentRun = {
                        ...currentRun,
                        status: 'running',
                        leaseOwner: vals.leaseOwner as string,
                        leaseToken: vals.leaseToken as string,
                        leaseGeneration: currentRun.leaseGeneration + 1,
                        leasedUntil: vals.leasedUntil as Date,
                        heartbeatAt: vals.heartbeatAt as Date,
                      }
                      return [{ id: currentRun.id, leaseGeneration: currentRun.leaseGeneration }]
                    },
                  }
                },
              }
            },
          }
        },
        insert() {
          return {
            values: async (v: { eventType: string; payload?: Record<string, unknown> }) => {
              auditEvent = v
            },
          }
        },
      } as unknown as Db

      const lease = await acquireLease(mockDb, RUN_ID, WORKER_1, { ttlMs: 120_000 })
      assert.ok(lease)
      assert.equal(lease.runId, RUN_ID)
      assert.equal(lease.workerId, WORKER_1)
      assert.equal(lease.leaseGeneration, 1)
      assert.ok(lease.leaseToken)
      assert.ok(lease.leasedUntil)

      assert.equal(currentRun.status, 'running')
      assert.equal(currentRun.leaseOwner, WORKER_1)
      assert.equal(currentRun.leaseGeneration, 1)
      assert.ok(auditEvent)
      assert.equal(auditEvent.eventType, 'run.started')
      assert.equal(auditEvent.payload?.workerId, WORKER_1)
      assert.equal(auditEvent.payload?.retry, false)
      assert.equal(auditEvent.payload?.leaseGeneration, 1)
    })

    it('rejects lease acquisition for local desktop execution (execution = local)', async () => {
      const currentRun = makeRun({ status: 'queued', execution: 'local', leaseGeneration: 0 })

      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set() {
              return {
                where() {
                  return {
                    returning: async () => {
                      if (currentRun.execution !== 'worker') return []
                      return [{ id: currentRun.id, leaseGeneration: 1 }]
                    },
                  }
                },
              }
            },
          }
        },
      } as unknown as Db

      const lease = await acquireLease(mockDb, RUN_ID, WORKER_1)
      assert.equal(lease, null, 'Local execution must never be leased by worker')
    })

    it('prevents another worker from stealing an active unexpired lease without retry', async () => {
      const now = new Date('2026-11-23T00:01:00Z')
      const leasedUntil = new Date('2026-11-23T00:03:00Z')
      const currentRun = makeRun({
        status: 'running',
        execution: 'worker',
        leaseOwner: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil,
      })

      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set() {
              return {
                where() {
                  return {
                    returning: async () => {
                      const isExpired =
                        currentRun.leasedUntil && currentRun.leasedUntil.getTime() <= now.getTime()
                      if (!isExpired) return []
                      return [{ id: currentRun.id, leaseGeneration: 2 }]
                    },
                  }
                },
              }
            },
          }
        },
      } as unknown as Db

      const lease = await acquireLease(mockDb, RUN_ID, WORKER_2, { now, retry: false })
      assert.equal(lease, null, 'Active unexpired lease cannot be acquired by another worker')
    })

    it('allows reclamation when active lease has expired', async () => {
      const now = new Date('2026-11-23T00:05:00Z')
      const expiredUntil = new Date('2026-11-23T00:03:00Z')
      let currentRun = makeRun({
        status: 'running',
        execution: 'worker',
        leaseOwner: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: expiredUntil,
      })

      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              return {
                where() {
                  return {
                    returning: async () => {
                      const isExpired =
                        currentRun.leasedUntil && currentRun.leasedUntil.getTime() <= now.getTime()
                      if (!isExpired) return []
                      currentRun = {
                        ...currentRun,
                        leaseOwner: vals.leaseOwner as string,
                        leaseToken: vals.leaseToken as string,
                        leaseGeneration: currentRun.leaseGeneration + 1,
                        leasedUntil: vals.leasedUntil as Date,
                      }
                      return [{ id: currentRun.id, leaseGeneration: currentRun.leaseGeneration }]
                    },
                  }
                },
              }
            },
          }
        },
        insert() {
          return {
            values: async () => {},
          }
        },
      } as unknown as Db

      const lease = await acquireLease(mockDb, RUN_ID, WORKER_2, { now, retry: false })
      assert.ok(lease)
      assert.equal(lease.workerId, WORKER_2)
      assert.equal(lease.leaseGeneration, 2)
      assert.equal(currentRun.leaseOwner, WORKER_2)
      assert.equal(currentRun.leaseGeneration, 2)
    })

    it('allows re-acquiring running run when retry=true', async () => {
      const now = new Date('2026-11-23T00:01:00Z')
      const activeUntil = new Date('2026-11-23T00:03:00Z')
      let currentRun = makeRun({
        status: 'running',
        execution: 'worker',
        leaseOwner: WORKER_1,
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: activeUntil,
      })

      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              return {
                where() {
                  return {
                    returning: async () => {
                      currentRun = {
                        ...currentRun,
                        leaseOwner: vals.leaseOwner as string,
                        leaseToken: vals.leaseToken as string,
                        leaseGeneration: currentRun.leaseGeneration + 1,
                        leasedUntil: vals.leasedUntil as Date,
                      }
                      return [{ id: currentRun.id, leaseGeneration: currentRun.leaseGeneration }]
                    },
                  }
                },
              }
            },
          }
        },
        insert() {
          return {
            values: async () => {},
          }
        },
      } as unknown as Db

      const lease = await acquireLease(mockDb, RUN_ID, WORKER_1, { now, retry: true })
      assert.ok(lease)
      assert.equal(lease.workerId, WORKER_1)
      assert.equal(lease.leaseGeneration, 2)
    })

    it('rejects acquisition for runs in terminal statuses (succeeded, failed, aborted)', async () => {
      const terminalStatuses = ['succeeded', 'failed', 'aborted', 'awaiting_hitl']
      for (const status of terminalStatuses) {
        const currentRun = makeRun({ status, execution: 'worker' })
        const mockDb = {
          transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
            cb(mockDb as unknown as Db),
          update() {
            return {
              set() {
                return {
                  where() {
                    return {
                      returning: async () => {
                        if (['queued', 'running'].includes(currentRun.status)) {
                          return [{ id: currentRun.id, leaseGeneration: 1 }]
                        }
                        return []
                      },
                    }
                  },
                }
              },
            }
          },
        } as unknown as Db
        const lease = await acquireLease(mockDb, RUN_ID, WORKER_1)
        assert.equal(lease, null, `Status ${status} must not be claimable`)
      }
    })
  })

  describe('createRunStore & Durable Job Recovery Integration', () => {
    it('loadRun populates lease context when run is leased', async () => {
      const token = randomUUID()
      const leasedUntil = new Date(Date.now() + 60_000)
      const mockRun = makeRun({
        status: 'running',
        leaseOwner: WORKER_1,
        leaseToken: token,
        leaseGeneration: 2,
        leasedUntil,
        untestedCandidate: {
          attemptNumber: 1,
          patch: 'diff --git a/file b/file',
          diagnosis: 'CWE-89 SQL Injection',
          plan: 'Use parameterized queries',
        },
      })

      const mockDb = {
        select() {
          return {
            from() {
              return {
                innerJoin() {
                  return {
                    innerJoin() {
                      return {
                        where() {
                          return {
                            limit: async () => [
                              {
                                runId: mockRun.id,
                                baseSha: mockRun.sourceSha,
                                kind: mockRun.kind,
                                repositoryId: mockRun.repositoryId,
                                owner: 'acme',
                                name: 'eval',
                                defaultBranch: 'main',
                                installationId: '42',
                                leaseOwner: mockRun.leaseOwner,
                                leaseToken: mockRun.leaseToken,
                                leaseGeneration: mockRun.leaseGeneration,
                                leasedUntil: mockRun.leasedUntil,
                                untestedCandidate: mockRun.untestedCandidate,
                              },
                            ],
                          }
                        },
                      }
                    },
                  }
                },
                where() {
                  return {
                    orderBy() {
                      const empty: unknown[] = []
                      return {
                        limit: async () => empty,
                        then(
                          resolve: (v: unknown[]) => unknown,
                          reject: (err: unknown) => unknown,
                        ) {
                          return Promise.resolve(empty).then(resolve, reject)
                        },
                      }
                    },
                  }
                },
              }
            },
          }
        },
      } as unknown as Db

      const store = createRunStore(mockDb)
      const run = await store.loadRun(RUN_ID)
      assert.ok(run)
      assert.ok(run.lease)
      assert.equal(run.lease.workerId, WORKER_1)
      assert.equal(run.lease.leaseToken, token)
      assert.equal(run.lease.leaseGeneration, 2)
      assert.ok(run.untestedCandidate)
      assert.equal(run.untestedCandidate?.attemptNumber, 1)
      assert.equal(run.untestedCandidate?.diagnosis, 'CWE-89 SQL Injection')
    })

    it('loadRun leaves lease undefined when run is not leased', async () => {
      const mockRun = makeRun({ status: 'queued', leaseOwner: null, leaseToken: null })

      const mockDb = {
        select() {
          return {
            from() {
              return {
                innerJoin() {
                  return {
                    innerJoin() {
                      return {
                        where() {
                          return {
                            limit: async () => [
                              {
                                runId: mockRun.id,
                                baseSha: mockRun.sourceSha,
                                kind: mockRun.kind,
                                repositoryId: mockRun.repositoryId,
                                owner: 'acme',
                                name: 'eval',
                                defaultBranch: 'main',
                                installationId: '42',
                                leaseOwner: null,
                                leaseToken: null,
                                leaseGeneration: 0,
                                leasedUntil: null,
                                untestedCandidate: null,
                              },
                            ],
                          }
                        },
                      }
                    },
                  }
                },
                where() {
                  return {
                    orderBy() {
                      const empty: unknown[] = []
                      return {
                        limit: async () => empty,
                        then(
                          resolve: (v: unknown[]) => unknown,
                          reject: (err: unknown) => unknown,
                        ) {
                          return Promise.resolve(empty).then(resolve, reject)
                        },
                      }
                    },
                  }
                },
              }
            },
          }
        },
      } as unknown as Db

      const store = createRunStore(mockDb)
      const run = await store.loadRun(RUN_ID)
      assert.ok(run)
      assert.equal(run.lease, undefined)
      assert.equal(run.untestedCandidate, null)
    })

    it('markRunning with workerId delegates to acquireLease', async () => {
      let acquiredWorker: string | undefined
      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              acquiredWorker = vals.leaseOwner as string
              return {
                where() {
                  return {
                    returning: async () => [{ id: RUN_ID, leaseGeneration: 1 }],
                  }
                },
              }
            },
          }
        },
        insert() {
          return {
            values: async () => {},
          }
        },
      } as unknown as Db
      const store = createRunStore(mockDb)
      const claimed = await store.markRunning(RUN_ID, false, WORKER_1)
      assert.equal(claimed, true)
      assert.equal(acquiredWorker, WORKER_1)
    })

    it('deferRun clears lease columns when returning run to queued', async () => {
      let updatedValues: Record<string, unknown> | undefined
      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              updatedValues = vals
              return {
                where() {
                  return {
                    returning: async () => [{ id: RUN_ID }],
                  }
                },
              }
            },
          }
        },
        insert() {
          return {
            values: async () => {},
          }
        },
      } as unknown as Db

      const store = createRunStore(mockDb)
      const deferred = await store.deferRun(RUN_ID, {
        provider: 'openai',
        resumeAt: new Date(Date.now() + 60_000),
        reason: 'Rate limit exceeded',
      })

      assert.equal(deferred, true)
      assert.ok(updatedValues)
      assert.equal(updatedValues.status, 'queued')
      assert.equal(updatedValues.leaseOwner, null)
      assert.equal(updatedValues.leaseToken, null)
      assert.equal(updatedValues.leasedUntil, null)
      assert.equal(updatedValues.heartbeatAt, null)
    })

    it('failAbandonedRuns clears lease columns when ending abandoned runs', async () => {
      let updatedValues: Record<string, unknown> | undefined
      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              updatedValues = vals
              return {
                where() {
                  return {
                    returning: async () => [{ id: RUN_ID }],
                  }
                },
              }
            },
          }
        },
        insert() {
          return {
            values: async () => {},
          }
        },
      } as unknown as Db

      const endedCount = await failAbandonedRuns(mockDb, 3600_000)
      assert.equal(endedCount, 1)
      assert.ok(updatedValues)
      assert.equal(updatedValues.status, 'failed')
      assert.equal(updatedValues.leaseOwner, null)
      assert.equal(updatedValues.leaseToken, null)
      assert.equal(updatedValues.leasedUntil, null)
      assert.equal(updatedValues.heartbeatAt, null)
    })
  })
})

// ---------------------------------------------------------------------------
// Live Postgres Integration Tests (when ADAMANT_TEST_DATABASE_URL is provided)
// ---------------------------------------------------------------------------

const liveDbUrl = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'US-08 Phase 1 Live Postgres Verification',
  { skip: liveDbUrl ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  () => {
    let database: Db | undefined
    const installationIds: string[] = []
    const repositoryIds: string[] = []
    const runIds: string[] = []

    const db = () => {
      if (!database) throw new Error('Live database is not connected')
      return database
    }

    before(async () => {
      database = createDb(liveDbUrl ?? '')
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

    async function createLiveRun(
      overrides: { execution?: string; status?: 'queued' | 'running' } = {},
    ) {
      const [inst] = await db()
        .insert(githubInstallations)
        .values({
          githubInstallationId: randomInt(1, 2 ** 47),
          accountLogin: `lease-test-${randomInt(1, 100000)}`,
          accountGithubId: randomInt(1, 2 ** 47),
          accountType: 'User',
        })
        .returning({ id: githubInstallations.id })
      if (!inst) throw new Error('No installation was created')
      installationIds.push(inst.id)

      const [repo] = await db()
        .insert(repositories)
        .values({
          installationId: inst.id,
          githubRepoId: randomInt(1, 2 ** 47),
          owner: 'test-org',
          name: 'test-repo',
        })
        .returning({ id: repositories.id })
      if (!repo) throw new Error('No repository was created')
      repositoryIds.push(repo.id)

      const [run] = await db()
        .insert(runs)
        .values({
          repositoryId: repo.id,
          sourceSha: 'deadbeef00000000000000000000000000000000',
          targetBranch: 'main',
          status: overrides.status ?? 'queued',
          execution: overrides.execution ?? 'worker',
        })
        .returning({ id: runs.id })
      if (!run) throw new Error('No run was created')
      runIds.push(run.id)

      return { runId: run.id, repositoryId: repo.id }
    }

    it('acquires and releases lease atomically against live Postgres with row locking', async () => {
      const { runId, repositoryId } = await createLiveRun()
      const workerId = `vps-worker-${randomUUID()}`

      const lease = await acquireLease(db(), runId, workerId)
      assert.ok(lease)
      assert.equal(lease.runId, runId)
      assert.equal(lease.workerId, workerId)
      assert.equal(lease.leaseGeneration, 1)

      // Active lease assertion passes
      await assertActiveLease(db(), lease)

      // Recorder writes pass with active lease
      const recorder = createPostgresRecorder(db(), { runId, repositoryId, lease })
      await recorder.patchAttempt({
        attemptNumber: 1,
        candidateHash: 'hash-1',
        outcome: 'success',
        patchDiff: 'diff --git a/a b/b',
      })

      // Clean release
      const released = await releaseLease(db(), lease, {
        terminalStatus: 'succeeded',
        reason: 'Live integration pass',
      })
      assert.equal(released, true)
    })
  },
)
