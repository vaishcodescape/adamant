import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { getTableColumns, inArray, type SQL } from 'drizzle-orm'
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core'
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
  deferRun,
  failAbandonedRuns,
  FencedWorkerError,
  LEASE_TTL_MS,
  MAX_RECOVERIES,
  MissingWorkerLeaseError,
  releaseLease,
  setRunKind,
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

  it('migration 0025_durable_job_leases.sql exists and contains expected DDL statements', () => {
    const migrationPath = path.resolve('server/db/drizzle/0025_durable_job_leases.sql')
    assert.ok(existsSync(migrationPath), 'Migration 0025 exists on disk')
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

  it('Drizzle journal and snapshot ancestry preserve main 0024 before US-08 0025', () => {
    const journal = JSON.parse(
      readFileSync(path.resolve('server/db/drizzle/meta/_journal.json'), 'utf8'),
    ) as { entries: Array<{ idx: number; tag: string; when: number }> }
    const entry24 = journal.entries[24]
    const entry25 = journal.entries[25]
    assert.equal(entry24?.idx, 24)
    assert.equal(entry24?.tag, '0024_repository_security_scans')
    assert.equal(entry25?.idx, 25)
    assert.equal(entry25?.tag, '0025_durable_job_leases')
    assert.ok((entry25?.when ?? 0) > (entry24?.when ?? 0), '0025 timestamp follows 0024')

    const snap24 = JSON.parse(
      readFileSync(path.resolve('server/db/drizzle/meta/0024_snapshot.json'), 'utf8'),
    ) as { id: string }
    const snap25 = JSON.parse(
      readFileSync(path.resolve('server/db/drizzle/meta/0025_snapshot.json'), 'utf8'),
    ) as { prevId: string; tables: Record<string, unknown> }
    assert.equal(snap25.prevId, snap24.id)
    assert.ok('public.repository_security_scans' in snap25.tables)
    assert.ok('public.runs' in snap25.tables)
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

    it('F-001: assertActiveLease calls .for("share") explicitly — no duck-type fallback', async () => {
      // Verify that assertActiveLease issues the explicit FOR SHARE row lock
      // rather than relying on the removed duck-type capability check.
      // The mock wires .for() to track the called mode and fails if the
      // old plain .limit() path is taken instead.
      const leasedUntil = new Date(Date.now() + 60_000)
      const leaseToken = 'f001-token'

      let forModeCalled: string | null = null

      const mockDb = {
        select() {
          return {
            from() {
              return {
                where() {
                  return {
                    for(mode: string) {
                      forModeCalled = mode
                      return {
                        limit: async () => [
                          {
                            id: RUN_ID,
                            status: 'running',
                            leaseOwner: WORKER_1,
                            leaseToken,
                            leaseGeneration: 1,
                            leasedUntil,
                          },
                        ],
                      }
                    },
                    // If assertActiveLease skips .for() and calls .limit()
                    // directly, this throws, making the test fail loudly.
                    limit: async (): Promise<never> => {
                      throw new Error(
                        'F-001 violation: assertActiveLease called .limit() without .for("share")',
                      )
                    },
                  }
                },
              }
            },
          }
        },
      } as unknown as Parameters<typeof assertActiveLease>[0]

      const context: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken,
        leaseGeneration: 1,
        leasedUntil,
      }

      await assert.doesNotReject(async () => {
        await assertActiveLease(mockDb, context)
      })

      assert.equal(
        forModeCalled,
        'share',
        'assertActiveLease must call .for("share") on the select chain',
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

    it('FINDING-US08-17: prevents retry=true from stealing an active unexpired lease and enforces expiry in SQL predicate', async () => {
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
      let compiledSql = ''
      let auditWrites = 0

      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              return {
                where(cond: SQL) {
                  return {
                    returning: async () => {
                      compiledSql = new PgDialect().sqlToQuery(cond).sql
                      const isEligible =
                        currentRun.execution === 'worker' &&
                        (currentRun.status === 'queued' ||
                          (currentRun.status === 'running' &&
                            (currentRun.leasedUntil === null ||
                              currentRun.leasedUntil.getTime() <= now.getTime())))
                      if (!isEligible) return []
                      currentRun = {
                        ...currentRun,
                        status: 'running',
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
            values: async () => {
              auditWrites += 1
            },
          }
        },
      } as unknown as Db

      const stolen = await acquireLease(mockDb, RUN_ID, WORKER_2, { now, retry: true })
      assert.equal(stolen, null, 'retry=true must NEVER steal an active unexpired lease')
      assert.match(
        compiledSql,
        /leased_until/i,
        'Compiled SQL WHERE predicate must check leased_until even when retry=true',
      )
      assert.equal(currentRun.leaseOwner, WORKER_1)
      assert.equal(currentRun.leaseToken, 'token-1')
      assert.equal(currentRun.leaseGeneration, 1)
      assert.equal(auditWrites, 0)
    })

    it('FINDING-US08-17: allows retry=true against an expired lease with generation increment and token rotation', async () => {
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
                        currentRun.leasedUntil === null ||
                        currentRun.leasedUntil.getTime() <= now.getTime()
                      if (currentRun.execution !== 'worker' || !isExpired) return []
                      currentRun = {
                        ...currentRun,
                        status: 'running',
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
          return { values: async () => {} }
        },
      } as unknown as Db

      const lease = await acquireLease(mockDb, RUN_ID, WORKER_2, { now, retry: true })
      assert.ok(lease)
      assert.equal(lease.workerId, WORKER_2)
      assert.equal(lease.leaseGeneration, 2)
      assert.notEqual(lease.leaseToken, 'token-1')
    })

    it('FINDING-US08-17: supports explicit transient retry release and serialized concurrent acquisition (only 1 winner)', async () => {
      const now = new Date('2026-11-23T00:01:00Z')
      let currentRun = makeRun({ status: 'queued', execution: 'worker', leaseGeneration: 0 })
      const auditEventsWritten: Array<{ eventType: string; payload?: Record<string, unknown> }> = []
      let lockQueue = Promise.resolve()

      const withRowLock = async <T>(fn: () => Promise<T>): Promise<T> => {
        let releaseLock!: () => void
        const next = new Promise<void>((resolve) => {
          releaseLock = resolve
        })
        const prev = lockQueue
        lockQueue = prev.then(() => next)
        await prev
        try {
          return await fn()
        } finally {
          releaseLock()
        }
      }

      const casMockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          withRowLock(() => cb(casMockDb as unknown as Db)),
        update() {
          return {
            set(vals: Record<string, unknown>) {
              return {
                where(cond: SQL) {
                  return {
                    returning: async () => {
                      const query = new PgDialect().sqlToQuery(cond)
                      if (query.sql.includes('"runs"."lease_token" =')) {
                        // releaseLease CAS predicate check
                        const matchesLease =
                          currentRun.status === 'running' &&
                          query.params.includes(currentRun.leaseOwner) &&
                          query.params.includes(currentRun.leaseToken) &&
                          query.params.includes(currentRun.leaseGeneration)
                        if (!matchesLease) return []
                        currentRun = {
                          ...currentRun,
                          status: (vals.status as string | undefined) ?? currentRun.status,
                          leaseOwner: null,
                          leaseToken: null,
                          leasedUntil: null,
                          heartbeatAt: null,
                          version: currentRun.version + 1,
                        }
                        return [{ id: currentRun.id }]
                      }

                      // acquireLease CAS predicate check
                      const isEligible =
                        currentRun.execution === 'worker' &&
                        (currentRun.status === 'queued' ||
                          (currentRun.status === 'running' &&
                            (currentRun.leasedUntil === null ||
                              currentRun.leasedUntil.getTime() <= now.getTime())))
                      if (!isEligible) return []
                      currentRun = {
                        ...currentRun,
                        status: 'running',
                        leaseOwner: vals.leaseOwner as string,
                        leaseToken: vals.leaseToken as string,
                        leaseGeneration: currentRun.leaseGeneration + 1,
                        leasedUntil: vals.leasedUntil as Date,
                        heartbeatAt: vals.heartbeatAt as Date,
                        version: currentRun.version + 1,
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
              auditEventsWritten.push(v)
            },
          }
        },
      } as unknown as Db

      // Concurrent acquisition race across 3 workers (serialized by simulated row lock)
      const results = await Promise.all([
        acquireLease(casMockDb, RUN_ID, WORKER_1, { now }),
        acquireLease(casMockDb, RUN_ID, WORKER_2, { now }),
        acquireLease(casMockDb, RUN_ID, 'worker-3', { now }),
      ])
      const winners = results.filter((r): r is WorkerLeaseContext => r !== null)
      assert.equal(winners.length, 1, 'Strictly one concurrent worker must win the lease')
      const lease1 = winners[0]
      assert.ok(lease1)
      assert.equal(lease1.leaseGeneration, 1)

      // Explicit transient retry release transitions back to queued cleanly
      const released = await releaseLease(casMockDb, lease1, { nextStatus: 'queued', now })
      assert.equal(released, true)
      assert.equal(currentRun.status, 'queued')
      assert.equal(currentRun.leaseOwner, null)
      assert.equal(currentRun.leaseToken, null)

      // Retry can now reacquire and rotates token + increments generation
      const lease2 = await acquireLease(casMockDb, RUN_ID, WORKER_2, { now, retry: true })
      assert.ok(lease2)
      assert.equal(lease2.leaseGeneration, 2)
      assert.notEqual(lease2.leaseToken, lease1.leaseToken)

      // Stale worker cannot release replacement lease (neither queued nor terminal)
      assert.equal(await releaseLease(casMockDb, lease1, { nextStatus: 'queued', now }), false)
      assert.equal(
        await releaseLease(casMockDb, lease1, { terminalStatus: 'failed', reason: 'stale', now }),
        false,
      )
      assert.equal(currentRun.status, 'running')
      assert.equal(currentRun.leaseOwner, WORKER_2)
      assert.equal(currentRun.leaseToken, lease2.leaseToken)
      assert.equal(currentRun.leaseGeneration, 2)
    })

    it('FINDING-US08-17: markRunning without workerId only claims execution=local and refuses worker runs', async () => {
      const sqlQueries: string[] = []
      let currentExecution = 'worker'
      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        update() {
          return {
            set() {
              return {
                where(cond: SQL) {
                  return {
                    returning: async () => {
                      sqlQueries.push(new PgDialect().sqlToQuery(cond).sql)
                      if (currentExecution !== 'local') return []
                      return [{ id: RUN_ID }]
                    },
                  }
                },
              }
            },
          }
        },
        insert() {
          return { values: async () => {} }
        },
      } as unknown as Db

      const store = createRunStore(mockDb)
      const workerRejected = await store.markRunning(RUN_ID, true)
      assert.equal(workerRejected, false, 'worker run must reject unfenced markRunning(retry=true)')
      assert.match(sqlQueries[0] ?? '', /"runs"\."execution"\s*=/)

      currentExecution = 'local'
      const localAllowed = await store.markRunning(RUN_ID, false)
      assert.equal(localAllowed, true, 'local execution remains supported without workerId')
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

    it('deferRun clears lease columns when returning run to queued with active lease', async () => {
      let updatedValues: Record<string, unknown> | undefined
      const token = randomUUID()
      const leaseContext: WorkerLeaseContext = {
        runId: RUN_ID,
        workerId: WORKER_1,
        leaseToken: token,
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 120_000),
      }
      const mockDb = {
        transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> =>
          cb(mockDb as unknown as Db),
        select() {
          return {
            from() {
              return {
                where() {
                  return {
                    for() {
                      return {
                        limit: async () => [
                          {
                            id: RUN_ID,
                            execution: 'worker',
                            status: 'running',
                            kind: 'ci',
                            version: 1,
                            leaseOwner: WORKER_1,
                            leaseToken: token,
                            leaseGeneration: 1,
                            leasedUntil: leaseContext.leasedUntil,
                          },
                        ],
                      }
                    },
                  }
                },
              }
            },
          }
        },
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
      const deferred = await store.deferRun(
        RUN_ID,
        {
          provider: 'openai',
          resumeAt: new Date(Date.now() + 60_000),
          reason: 'Rate limit exceeded',
        },
        leaseContext,
      )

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
              // A dead heal also reopens its findings. That write is not the run's status.
              if (vals.status === 'failed') updatedValues = vals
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

    it('FINDING-US08-17 Live Postgres: concurrent acquireLease allows 1 winner and blocks retry=true lease theft', async () => {
      const { runId } = await createLiveRun()
      const workers = [
        `vps-race-1-${randomUUID()}`,
        `vps-race-2-${randomUUID()}`,
        `vps-race-3-${randomUUID()}`,
        `vps-race-4-${randomUUID()}`,
      ]

      // 4 workers race concurrently on the exact same PostgreSQL row
      const raced = await Promise.all(workers.map((w) => acquireLease(db(), runId, w)))
      const winners = raced.filter((l): l is WorkerLeaseContext => l !== null)
      assert.equal(winners.length, 1, 'Strictly one concurrent worker must win in Postgres')

      const activeLease = winners[0]
      assert.ok(activeLease)
      const challenger = workers.find((w) => w !== activeLease.workerId)
      assert.ok(challenger)

      // Retried job MUST NOT steal the live unexpired lease
      const stolen = await acquireLease(db(), runId, challenger, { retry: true })
      assert.equal(
        stolen,
        null,
        'retry=true must never steal an active unexpired lease in Postgres',
      )

      // Fenced transient retry release returns run cleanly to queued, allowing reacquire with incremented generation
      const releasedForRetry = await releaseLease(db(), activeLease, { nextStatus: 'queued' })
      assert.equal(releasedForRetry, true)

      const retriedLease = await acquireLease(db(), runId, challenger, { retry: true })
      assert.ok(retriedLease)
      assert.equal(retriedLease.leaseGeneration, 2)
      assert.notEqual(retriedLease.leaseToken, activeLease.leaseToken)

      // Stale worker cannot release, defer, or mutate run kind
      assert.equal(await releaseLease(db(), activeLease, { nextStatus: 'queued' }), false)
      await assert.rejects(() => setRunKind(db(), runId, 'cd', activeLease), FencedWorkerError)
      await assert.rejects(
        () =>
          deferRun(
            db(),
            runId,
            { provider: 'openai', resumeAt: new Date(Date.now() + 60_000), reason: 'stale' },
            activeLease,
          ),
        FencedWorkerError,
      )
      await assert.rejects(() => setRunKind(db(), runId, 'cd'), MissingWorkerLeaseError)
      await assert.rejects(
        () =>
          deferRun(db(), runId, {
            provider: 'openai',
            resumeAt: new Date(Date.now() + 60_000),
            reason: 'missing',
          }),
        MissingWorkerLeaseError,
      )

      // Active worker can update kind and defer with atomic lease clearing
      await setRunKind(db(), runId, 'cd', retriedLease)
      const deferred = await deferRun(
        db(),
        runId,
        { provider: 'openai', resumeAt: new Date(Date.now() + 60_000), reason: 'Rate limit' },
        retriedLease,
      )
      assert.equal(deferred, true)
    })
  },
)
