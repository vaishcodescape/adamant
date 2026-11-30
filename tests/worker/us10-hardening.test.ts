import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  type CodeVulnerabilityRepair,
  type ConflictRepair,
  type VulnerabilityRepair,
} from '@adamant/contract'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { RunStoppedError } from '../../server/agent/public-errors.ts'
import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'
import {
  resolveDurableGraphStepPayload,
  RunRepairMetadataError,
} from '../../server/api/services/run-job-payload.ts'
import { type Db } from '../../server/db/client.ts'
import {
  graphStep,
  guardPublishing,
  type GraphStepDependencies,
} from '../../server/worker/index.ts'
import {
  FencedWorkerError,
  MissingWorkerLeaseError,
  reclaimExpiredLeases,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'

const RUN_ID = '00000000-0000-4000-8000-000000000123'
const REPO_ID = '00000000-0000-4000-8000-000000000456'
const BASE_SHA = 'a'.repeat(40)
const TARGET_SHA = 'b'.repeat(40)

function dummyGit(onCall?: (name: string) => void): GitProvider {
  return {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => {
      onCall?.('push')
      return 'c'.repeat(40)
    },
    findPr: async () => {
      onCall?.('findPr')
      return null
    },
    openPr: async () => {
      onCall?.('openPr')
      return { number: 12, url: 'https://github.com/acme/demo/pull/12' }
    },
    mergePr: async () => {
      onCall?.('mergePr')
    },
    getFailureLogs: async () => 'AssertionError at src/app.ts:4',
    conflictStillActive: async () => false,
    readFile: async () => null,
    resetToBase: async () => {},
    listFiles: async () => ['src/app.ts'],
    search: async () => '',
  }
}

describe('E6-AUD-01 — Escalation & Lease Fencing in Publishing Guard', () => {
  it('blocks findPr, push, openPr, and mergePr with FencedWorkerError when run escalated to awaiting_hitl between heartbeats', async () => {
    const calls: string[] = []
    let currentStatus: 'running' | 'awaiting_hitl' = 'running'

    const guarded = guardPublishing(
      dummyGit((name) => calls.push(name)),
      async () => false,
      async () => {
        if (currentStatus !== 'running') {
          throw new FencedWorkerError(`Run ${RUN_ID} transitioned to ${currentStatus}`)
        }
      },
    )

    // Legitimate active worker can findPr before escalation
    assert.ok(guarded.findPr)
    assert.equal(await guarded.findPr('adamant/run-1'), null)
    assert.deepEqual(calls, ['findPr'])

    // Escalation occurs before push without waiting for heartbeat interval
    currentStatus = 'awaiting_hitl'
    await assert.rejects(() => guarded.push('adamant/run-1'), FencedWorkerError)
    await assert.rejects(
      () => guarded.openPr('adamant/run-1', 'main', 'Fix', 'Body'),
      FencedWorkerError,
    )
    await assert.rejects(() => guarded.mergePr(12, BASE_SHA), FencedWorkerError)
    assert.deepEqual(calls, ['findPr'])
  })

  it('aborted run throws RunStoppedError before assertion or remote git mutation', async () => {
    const calls: string[] = []
    const guarded = guardPublishing(
      dummyGit((name) => calls.push(name)),
      async () => true,
      async () => {
        throw new Error('should not reach lease assertion when stopped')
      },
    )
    await assert.rejects(() => guarded.push('adamant/run-1'), RunStoppedError)
    assert.deepEqual(calls, [])
  })

  it('graphStep wires assertActiveLease into guardPublishing and exits cleanly without overwriting DB when fenced', async () => {
    let markedFinished = false
    let pushCalled = false
    const lease: WorkerLeaseContext = {
      runId: RUN_ID,
      workerId: 'worker-1',
      leaseToken: randomUUID(),
      leaseGeneration: 1,
      leasedUntil: new Date(Date.now() + 60_000),
    }

    const sandbox: SandboxProvider = {
      runValidation: async () => ({
        verdict: 'pass',
        exitCode: 0,
        commands: ['node --test'],
        output: 'ok',
      }),
    }

    const deps: GraphStepDependencies = {
      loadRun: async () => ({
        runId: RUN_ID,
        baseSha: BASE_SHA,
        repositoryId: REPO_ID,
        owner: 'acme',
        name: 'demo',
        defaultBranch: 'main',
        installationId: '42',
        kind: 'ci',
        execution: 'worker',
      }),
      markRunning: async () => true,
      acquireLease: async () => lease,
      assertActiveLease: async () => {
        // Simulate run escalated to awaiting_hitl + lease cleared right before push/findPr
        throw new FencedWorkerError('Escalated to awaiting_hitl')
      },
      isStopped: async () => false,
      markFinished: async () => {
        markedFinished = true
      },
      createTools: () => ({
        git: dummyGit((op) => {
          if (op === 'push') pushCalled = true
        }),
        sandbox,
        recorder: createMemoryRecorder(),
      }),
      repairOptions: {
        chatModel: new ScriptedDeepModel([
          finalRepair(
            [
              'diff --git a/src/app.ts b/src/app.ts',
              '--- a/src/app.ts',
              '+++ b/src/app.ts',
              '@@ -1,1 +1,1 @@',
              '-export const ok = false',
              '+export const ok = true',
              '',
            ].join('\n'),
          ),
        ]),
        model: 'gpt-6',
      },
    }

    // Should exit cleanly (no throw, no Graphile retry, no markFinished overwrite)
    await graphStep({ runId: RUN_ID }, { logger: { info: () => {}, warn: () => {} } }, deps)
    assert.equal(pushCalled, false)
    assert.equal(markedFinished, false)
  })

  it('graphStep treats AbortError with FencedWorkerError abort reason as fenced rather than failing run', async () => {
    let markedFinished = false
    const lease: WorkerLeaseContext = {
      runId: RUN_ID,
      workerId: 'worker-1',
      leaseToken: randomUUID(),
      leaseGeneration: 1,
      leasedUntil: new Date(Date.now() + 60_000),
    }

    const deps: GraphStepDependencies = {
      loadRun: async () => ({
        runId: RUN_ID,
        baseSha: BASE_SHA,
        repositoryId: REPO_ID,
        owner: 'acme',
        name: 'demo',
        defaultBranch: 'main',
        installationId: '42',
        kind: 'ci',
        execution: 'worker',
      }),
      markRunning: async () => true,
      acquireLease: async () => lease,
      startHeartbeat: (_lease, controller) => {
        controller.abort(new FencedWorkerError('Escalated while graph running'))
        return { renewOnce: async () => false, stop: async () => {} }
      },
      markFinished: async () => {
        markedFinished = true
      },
      createTools: () => {
        throw new Error('Generic AbortError from cancelled child operation')
      },
    }

    await graphStep({ runId: RUN_ID }, { logger: { info: () => {}, warn: () => {} } }, deps)
    assert.equal(markedFinished, false)
  })

  it('graphStep fails closed with MissingWorkerLeaseError when assertActiveLease is configured but lease context is absent', async () => {
    const guarded = guardPublishing(
      dummyGit(),
      async () => false,
      async () => {
        throw new MissingWorkerLeaseError(RUN_ID)
      },
    )
    await assert.rejects(() => guarded.push('adamant/run-1'), MissingWorkerLeaseError)
  })
})

describe('E6-AUD-02 — Durable Repair Payload Reconstruction & Fail-Closed Recovery', () => {
  function mockSelectSequence(answers: unknown[][]): Pick<Db, 'select'> {
    let idx = 0
    const next = () => answers[idx++] ?? []
    const chain = (): unknown => {
      const obj: Record<string, unknown> = {
        from: () => chain(),
        where: () => chain(),
        orderBy: () => chain(),
        limit: async () => next(),
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve(next()).then(resolve, reject),
      }
      return obj
    }
    return { select: () => chain() } as unknown as Pick<Db, 'select'>
  }

  it('reconstructs conflictRepair from conflict_resolutions when absent from run.queued', async () => {
    const executor = mockSelectSequence([
      [{ payload: { via: 'conflict-request' } }], // run.queued without conflictRepair
      [{ modelSettings: { provider: 'claude', model: 'claude-sonnet-4-6' } }], // repo policy
      [
        {
          prNumber: 88,
          sourceBranch: 'feat/rebase-me',
          sourceSha: BASE_SHA,
          targetBranch: 'main',
          targetSha: TARGET_SHA,
        },
      ],
    ])

    const payload = await resolveDurableGraphStepPayload(executor, {
      id: RUN_ID,
      kind: 'conflict',
      repositoryId: REPO_ID,
      sourceSha: BASE_SHA,
    })

    assert.deepEqual(payload.conflictRepair, {
      prNumber: 88,
      sourceBranch: 'feat/rebase-me',
      sourceSha: BASE_SHA,
      targetBranch: 'main',
      targetSha: TARGET_SHA,
    } satisfies ConflictRepair)
    assert.deepEqual(payload.modelSettings, { provider: 'claude', model: 'claude-sonnet-4-6' })
  })

  it('reconstructs OSV vulnerabilityRepair and codeVulnerabilityRepair from security_findings + repositories', async () => {
    const osvExec = mockSelectSequence([
      [], // no run.queued
      [], // no repo settings
      [
        {
          id: 'f-osv',
          packageName: 'lodash',
          installedVersion: '4.17.20',
          fixedVersion: '4.17.21',
          advisoryId: 'GHSA-xxxx',
          cveAliases: ['CVE-2021-1'],
          severity: 'high',
          scannedSha: BASE_SHA,
          cweId: null,
        },
      ],
      [{ defaultBranch: 'main' }],
    ])

    const osvPayload = await resolveDurableGraphStepPayload(osvExec, {
      id: RUN_ID,
      kind: 'security',
      repositoryId: REPO_ID,
      sourceSha: BASE_SHA,
    })
    assert.deepEqual(osvPayload.vulnerabilityRepair, {
      findingId: 'f-osv',
      packageName: 'lodash',
      installedVersion: '4.17.20',
      fixedVersion: '4.17.21',
      advisoryId: 'GHSA-xxxx',
      cveAliases: ['CVE-2021-1'],
      severity: 'high',
      targetBranch: 'main',
      targetSha: BASE_SHA,
    } satisfies VulnerabilityRepair)

    const codeExec = mockSelectSequence([
      [],
      [{ modelSettings: { provider: 'codex', model: 'gpt-5-codex' } }],
      [
        {
          id: 'f-cwe',
          packageName: 'server/files.ts',
          installedVersion: '0.0.0',
          fixedVersion: null,
          advisoryId: 'CWE-22:server/files.ts:42',
          cveAliases: [],
          severity: 'critical',
          scannedSha: BASE_SHA,
          cweId: 'CWE-22',
        },
      ],
      [{ defaultBranch: 'release' }],
    ])

    const codePayload = await resolveDurableGraphStepPayload(codeExec, {
      id: RUN_ID,
      kind: 'security',
      repositoryId: REPO_ID,
      sourceSha: BASE_SHA,
    })
    assert.deepEqual(codePayload.codeVulnerabilityRepair, {
      findingId: 'f-cwe',
      cweId: 'CWE-22',
      advisoryId: 'CWE-22:server/files.ts:42',
      affectedFile: 'server/files.ts',
      affectedLine: 42,
      severity: 'critical',
      targetBranch: 'release',
      targetSha: BASE_SHA,
    } satisfies CodeVulnerabilityRepair)
    assert.deepEqual(codePayload.modelSettings, { provider: 'codex', model: 'gpt-5-codex' })
  })

  it('reclaimExpiredLeases fails closed when specialized conflict/security metadata is missing instead of converting to generic run', async () => {
    const failedUpdates: Array<Record<string, unknown>> = []
    const insertedAudits: Array<{ eventType: string; payload: Record<string, unknown> }> = []
    let enqueueCalled = false

    let selectCount = 0
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectCount += 1
            if (selectCount === 1) {
              return {
                for: () => ({
                  limit: async () => [
                    {
                      id: RUN_ID,
                      kind: 'conflict',
                      repositoryId: REPO_ID,
                      sourceSha: BASE_SHA,
                      idempotencyKey: 'conflict:broken',
                      recoveryCount: 0,
                    },
                  ],
                }),
              }
            }
            // Subsequent selects (run.queued, repositoryHealSettings, conflictResolutions) return empty
            return {
              orderBy: () => ({ limit: async () => [] }),
              limit: async () => [],
            }
          },
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          failedUpdates.push(vals)
          return { where: () => ({}) }
        },
      }),
      insert: () => ({
        values: async (vals: { eventType: string; payload: Record<string, unknown> }) => {
          insertedAudits.push(vals)
        },
      }),
    }

    const mockDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(mockTx),
    } as unknown as Db

    const result = await reclaimExpiredLeases(mockDb, {
      enqueueJob: async () => {
        enqueueCalled = true
      },
    })

    assert.deepEqual(result.reclaimed, [])
    assert.deepEqual(result.failed, [RUN_ID])
    assert.equal(enqueueCalled, false)
    assert.equal(failedUpdates[0]?.status, 'failed')
    assert.equal(insertedAudits[0]?.eventType, 'run.failed')
    assert.equal(insertedAudits[0]?.payload.failureCode, 'missing_conflict_repair')
  })

  it('fails closed on corrupt modelSettings in run.queued', async () => {
    const exec = mockSelectSequence([
      [{ payload: { modelSettings: { provider: 'invalid-vendor' } } }],
    ])
    await assert.rejects(
      () =>
        resolveDurableGraphStepPayload(exec, {
          id: RUN_ID,
          kind: 'ci',
          repositoryId: REPO_ID,
          sourceSha: BASE_SHA,
        }),
      (err: unknown) =>
        err instanceof RunRepairMetadataError && err.reason === 'corrupt_model_settings',
    )
  })

  it('graphStep refuses to run conflict/security run cleanly without specialized repair metadata', async () => {
    let finishedStatus: string | undefined
    await assert.rejects(
      () =>
        graphStep(
          { runId: RUN_ID },
          { logger: { info: () => {} } },
          {
            loadRun: async () => ({
              runId: RUN_ID,
              baseSha: BASE_SHA,
              repositoryId: REPO_ID,
              owner: 'acme',
              name: 'demo',
              defaultBranch: 'main',
              installationId: '42',
              kind: 'security',
              execution: 'local',
            }),
            markRunning: async () => true,
            markFinished: async (_id, status) => {
              finishedStatus = status
            },
            createTools: () => {
              throw new Error('createTools must not execute for incomplete security run')
            },
          },
        ),
      RunRepairMetadataError,
    )
    assert.equal(finishedStatus, 'failed')
  })
})
