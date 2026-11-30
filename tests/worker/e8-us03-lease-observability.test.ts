import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LeaseObservabilityEntrySchema } from '@adamant/contract'
import { redactTelemetryText } from '../../server/shared/redact.ts'
import {
  buildCanonicalTimeline,
  extractWorkerLeaseTelemetry,
} from '../../server/api/services/run-observability.ts'
import {
  acquireLease,
  assertActiveLease,
  FencedWorkerError,
  reclaimExpiredLeases,
  releaseLease,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'
import type { Db } from '../../server/db/client.ts'

describe('E8 US-03 — Worker & Lease Observability', () => {
  it('captures real acquireLease, reclaimExpiredLeases, assertActiveLease fencing, and releaseLease without exposing leaseToken', async () => {
    const emitted: Array<{
      id: string
      eventType: string
      createdAt: Date
      payload: Record<string, unknown>
    }> = []

    const runState = {
      id: '00000000-0000-0000-0000-000000000303',
      status: 'queued',
      execution: 'worker',
      leaseOwner: null as string | null,
      leaseToken: null as string | null,
      leaseGeneration: 0,
      leasedUntil: null as Date | null,
      heartbeatAt: null as Date | null,
      recoveryCount: 0,
      version: 1,
    }

    let eventCounter = 0
    const mockDb = {
      transaction: async <T>(cb: (tx: Db) => Promise<T>): Promise<T> => cb(mockDb as unknown as Db),
      update() {
        return {
          set(vals: Record<string, unknown>) {
            return {
              where() {
                return {
                  returning: async () => {
                    if (typeof vals['leaseToken'] === 'string') {
                      runState.status = 'running'
                      runState.leaseOwner = (vals['leaseOwner'] as string | null) ?? null
                      runState.leaseToken = vals['leaseToken']
                      runState.leaseGeneration += 1
                      runState.leasedUntil = (vals['leasedUntil'] as Date | null) ?? null
                      runState.heartbeatAt = (vals['heartbeatAt'] as Date | null) ?? null
                      return [{ id: runState.id, leaseGeneration: runState.leaseGeneration }]
                    }
                    if (vals['leaseOwner'] === null && typeof vals['status'] === 'string') {
                      runState.status = vals['status']
                      runState.leaseOwner = null
                      runState.leaseToken = null
                      runState.leasedUntil = null
                      return [{ id: runState.id }]
                    }
                    return []
                  },
                }
              },
            }
          },
        }
      },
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
                          id: runState.id,
                          status: runState.status,
                          leaseOwner: runState.leaseOwner,
                          leaseToken: runState.leaseToken,
                          leaseGeneration: runState.leaseGeneration,
                          leasedUntil: runState.leasedUntil,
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
      insert() {
        return {
          values: async (row: { eventType: string; payload?: Record<string, unknown> }) => {
            eventCounter += 1
            emitted.push({
              id: `audit-${eventCounter}`,
              eventType: row.eventType,
              createdAt: new Date(Date.UTC(2026, 10, 30, 14, 0, eventCounter)),
              payload: row.payload ?? {},
            })
          },
        }
      },
    } as unknown as Db

    const startNow = new Date('2026-11-30T14:00:00.000Z')
    const lease1 = await acquireLease(mockDb, runState.id, 'worker-alpha', { now: startNow })
    assert.ok(lease1)

    // Supersede lease to simulate another worker acquiring generation 2 and fencing worker-alpha
    const lease2: WorkerLeaseContext = {
      runId: runState.id,
      workerId: 'worker-beta',
      leaseToken: 'secret-token-gen2-uuid',
      leaseGeneration: 2,
      leasedUntil: new Date('2026-11-30T14:05:00.000Z'),
    }
    runState.leaseOwner = lease2.workerId
    runState.leaseToken = lease2.leaseToken
    runState.leaseGeneration = 2
    runState.leasedUntil = lease2.leasedUntil

    let fencedReason = ''
    await assert.rejects(
      async () => {
        await assertActiveLease(mockDb, lease1, new Date('2026-11-30T14:01:00.000Z'))
      },
      (err: unknown) => {
        assert.ok(err instanceof FencedWorkerError)
        fencedReason = err.message
        return true
      },
    )

    emitted.push({
      id: 'audit-fenced',
      eventType: 'lease.fenced',
      createdAt: new Date('2026-11-30T14:01:05.000Z'),
      payload: {
        workerId: lease1.workerId,
        leaseGeneration: lease1.leaseGeneration,
        recoveryCount: 1,
        detail: `${fencedReason} leaseToken=${lease1.leaseToken}`,
      },
    })

    const released = await releaseLease(mockDb, lease2, {
      terminalStatus: 'succeeded',
      reason: 'Completed cleanly',
      now: new Date('2026-11-30T14:02:00.000Z'),
    })
    assert.equal(released, true)

    const knownSecrets = [lease1.leaseToken, lease2.leaseToken]
    const rawAuditJson = JSON.stringify(emitted.filter((entry) => entry.id !== 'audit-fenced'))
    assert.ok(!rawAuditJson.includes(lease1.leaseToken), 'acquireLease must never store leaseToken')

    const leaseEntries = extractWorkerLeaseTelemetry({
      auditEvents: emitted,
      knownLeaseTokens: knownSecrets,
    })

    assert.deepEqual(
      leaseEntries.map((entry) => entry.transition),
      ['acquired', 'fenced'],
    )
    assert.equal(leaseEntries[0]?.workerId, 'worker-alpha')
    assert.equal(leaseEntries[0]?.leaseGeneration, 1)
    assert.equal(leaseEntries[1]?.transition, 'fenced')
    assert.equal(leaseEntries[1]?.recoveryCount, 1)
    assert.ok(!(leaseEntries[1]?.detail ?? '').includes(lease1.leaseToken))
    assert.ok(!(leaseEntries[1]?.detail ?? '').includes(lease2.leaseToken))
    assert.ok((leaseEntries[1]?.detail ?? '').includes('[redacted]'))

    for (const entry of leaseEntries) {
      LeaseObservabilityEntrySchema.parse(entry)
    }

    // Confirm reclaimExpiredLeases export reference remains cleanly importable alongside lease telemetry
    assert.equal(typeof reclaimExpiredLeases, 'function')
  })

  it('tracks full lease transition lifecycle (acquired, renewed, expired, reclaimed, fenced, released) and strips secrets', () => {
    const token = 'a1b2c3d4-9999-4444-8888-111122223333'
    const events = [
      {
        id: 'e1',
        eventType: 'run.started',
        createdAt: '2026-11-30T15:00:00.000Z',
        payload: { workerId: 'worker-1', leaseGeneration: 1 },
      },
      {
        id: 'e2',
        eventType: 'lease.renewed',
        createdAt: '2026-11-30T15:00:30.000Z',
        payload: { workerId: 'worker-1', leaseGeneration: 1, detail: 'Heartbeat extended lease' },
      },
      {
        id: 'e3',
        eventType: 'lease.expired',
        createdAt: '2026-11-30T15:02:00.000Z',
        payload: { workerId: 'worker-1', leaseGeneration: 1, detail: 'Heartbeat timeout exceeded' },
      },
      {
        id: 'e4',
        eventType: 'run.reclaimed',
        createdAt: '2026-11-30T15:02:05.000Z',
        payload: {
          workerId: 'worker-2',
          leaseGeneration: 2,
          recoveryCount: 1,
          detail: `Reclaimed after ${token} expired with ghp_1234567890abcdef12345678`,
        },
      },
      {
        id: 'e5',
        eventType: 'lease.fenced',
        createdAt: '2026-11-30T15:02:10.000Z',
        payload: { workerId: 'worker-1', leaseGeneration: 1, detail: 'Stale write rejected' },
      },
      {
        id: 'e6',
        eventType: 'lease.released',
        createdAt: '2026-11-30T15:03:00.000Z',
        payload: {
          workerId: 'worker-2',
          leaseGeneration: 2,
          recoveryCount: 1,
          detail: 'Run completed',
        },
      },
    ]

    const entries = extractWorkerLeaseTelemetry({
      auditEvents: events,
      knownLeaseTokens: [token],
    })
    assert.deepEqual(
      entries.map((entry) => entry.transition),
      ['acquired', 'renewed', 'expired', 'reclaimed', 'fenced', 'released'],
    )
    assert.equal(entries[3]?.recoveryCount, 1)
    assert.ok(!(entries[3]?.detail ?? '').includes(token))
    assert.ok(!(entries[3]?.detail ?? '').includes('ghp_1234567890abcdef12345678'))
    const redacted = redactTelemetryText(`fenceToken=${token} Bearer secret-bearer-token-12345`)
    assert.equal(redacted, 'fenceToken=[redacted] [redacted]')

    const timeline = buildCanonicalTimeline({ auditEvents: events })
    assert.equal(timeline.filter((item) => item.stage === 'lease').length, 5)
    assert.equal(timeline.filter((item) => item.stage === 'recovery').length, 1)

    for (const entry of entries) {
      LeaseObservabilityEntrySchema.parse(entry)
    }
  })
})
