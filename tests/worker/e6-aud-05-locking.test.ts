import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { type Db } from '../../server/db/client.ts'
import {
  deferRun,
  reclaimExpiredLeases,
  setRunKind,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'

const RUN_ID = '00000000-0000-4000-8000-000000000777'

describe('E6-AUD-05 — Explicit Drizzle FOR UPDATE / SKIP LOCKED Locking', () => {
  it('reclaimExpiredLeases invokes .for("update", { skipLocked: true }) without duck-type fallback', async () => {
    const forCalls: Array<{ mode: string; config: unknown }> = []

    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: (mode: string, config?: unknown) => {
              forCalls.push({ mode, config })
              return {
                limit: async () => [],
              }
            },
          }),
        }),
      }),
    }

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockTx),
    } as unknown as Db

    await reclaimExpiredLeases(mockDb)
    assert.deepEqual(forCalls, [{ mode: 'update', config: { skipLocked: true } }])

    // Confirm missing .for() fails closed instead of running an unlocked SELECT ... LIMIT
    const unlockedMockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
        cb({
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [],
              }),
            }),
          }),
        }),
    } as unknown as Db

    await assert.rejects(() => reclaimExpiredLeases(unlockedMockDb), {
      name: 'TypeError',
      message: /\.for is not a function/,
    })
  })

  it('deferRun and setRunKind invoke .for("update") explicitly via lockRunForMutation', async () => {
    const forModes: string[] = []
    const token = randomUUID()
    const now = new Date('2026-11-29T12:00:00Z')
    const lease: WorkerLeaseContext = {
      runId: RUN_ID,
      workerId: 'worker-1',
      leaseToken: token,
      leaseGeneration: 1,
      leasedUntil: new Date('2026-11-29T12:05:00Z'),
    }

    const makeMockDb = () =>
      ({
        transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
          cb({
            select: () => ({
              from: () => ({
                where: () => ({
                  for: (mode: string) => {
                    forModes.push(mode)
                    return {
                      limit: async () => [
                        {
                          id: RUN_ID,
                          execution: 'worker',
                          status: 'running',
                          kind: 'ci',
                          version: 1,
                          leaseOwner: 'worker-1',
                          leaseToken: token,
                          leaseGeneration: 1,
                          leasedUntil: lease.leasedUntil,
                        },
                      ],
                    }
                  },
                }),
              }),
            }),
            update: () => ({
              set: () => ({
                where: () => ({
                  returning: async () => [{ id: RUN_ID }],
                }),
              }),
            }),
            insert: () => ({
              values: async () => {},
            }),
          }),
      }) as unknown as Db

    const deferred = await deferRun(
      makeMockDb(),
      RUN_ID,
      { provider: 'codex', resumeAt: new Date('2026-11-29T12:10:00Z'), reason: 'Limit' },
      lease,
      { now },
    )
    assert.equal(deferred, true)

    await setRunKind(makeMockDb(), RUN_ID, 'cd', lease, { now })
    assert.deepEqual(forModes, ['update', 'update'])

    // Confirm missing .for() fails closed instead of returning unlocked row
    const unlockedMockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
        cb({
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [],
              }),
            }),
          }),
        }),
    } as unknown as Db

    await assert.rejects(
      () =>
        deferRun(
          unlockedMockDb,
          RUN_ID,
          { provider: 'codex', resumeAt: new Date('2026-11-29T12:10:00Z'), reason: 'Limit' },
          lease,
          { now },
        ),
      { name: 'TypeError', message: /\.for is not a function/ },
    )
  })
})
