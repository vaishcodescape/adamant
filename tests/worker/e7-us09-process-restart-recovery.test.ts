import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { type Db } from '../../server/db/client.ts'
import { type GitProvider } from '../../server/agent/deps.ts'
import { compileHealGraph } from '../../server/agent/graph.ts'
import { normalizePatch } from '../../server/agent/patch.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { initialState, sweepPublishingRuns } from '../../server/worker/index.ts'
import { ABANDONED_RUN_AGE_MS, failAbandonedRuns, type HealRun } from '../../server/worker/runs.ts'

const REPO = { owner: 'octo', name: 'repo', installationId: '1', defaultBranch: 'main' }
const BASE_SHA = 'a'.repeat(40)
const HEAD_SHA = 'b'.repeat(40)
const VALID_PATCH = [
  'diff --git a/src/math.ts b/src/math.ts',
  '--- a/src/math.ts',
  '+++ b/src/math.ts',
  '@@ -1,3 +1,3 @@',
  ' export function add(a: number, b: number) {',
  '-  return a - b',
  '+  return a + b',
  ' }',
].join('\n')

function baseGit(): GitProvider {
  return {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => HEAD_SHA,
    openPr: async () => ({
      number: 55,
      url: 'https://github.com/octo/repo/pull/55',
      created: true,
    }),
    mergePr: async () => {},
    getFailureLogs: async () => 'AssertionError: expected 3\n at src/math.ts:2:3',
    conflictStillActive: async () => false,
    readFile: async () => ({ path: 'src/math.ts', text: 'export function add(a,b){return a-b}' }),
    resetToBase: async () => {},
    listFiles: async () => ['src/math.ts'],
    search: async () => '',
  }
}

describe('E7 US-09 — Process Restart with Pending, Publishing, and Abandoned Jobs', () => {
  it('reconciles publishing runs accurately across merged, open, API-outage, and orphaned states on restart sweep', async () => {
    const settled: string[] = []
    const reverted: string[] = []
    const logs: string[] = []

    const injector = createTestFaultInjector([
      {
        checkpoint: 'github.api.request',
        runId: 'run-pub-outage',
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => new Error('GitHub temporarily unavailable during startup sweep'),
        },
      },
    ])

    await sweepPublishingRuns(
      ['run-pub-merged', 'run-pub-open', 'run-pub-outage', 'run-pub-orphan'],
      {
        logger: {
          info: (msg, meta) => {
            logs.push(`${msg}:${String(meta?.runId ?? '')}`)
          },
        },
        recoverPublishingRun: async (runId) =>
          runId === 'run-pub-orphan'
            ? null
            : {
                runId,
                installationId: '1',
                owner: 'octo',
                name: 'repo',
                prNumber: 55,
                headRef: `adamant/${runId}`,
                headSha: HEAD_SHA,
                candidateHash: 'c'.repeat(64),
                baseSha: BASE_SHA,
              },
        pullRequestState: async ({ owner, name }) => {
          assert.equal(`${owner}/${name}`, 'octo/repo')
          // Order of calls matches remaining non-orphan runs: merged, open, outage
          if (settled.length === 0) {
            return {
              state: 'closed',
              merged: true,
              headRef: 'adamant/run-pub-merged',
              headSha: HEAD_SHA,
              headRepoFullName: 'octo/repo',
            }
          }
          if (reverted.length === 0) {
            return {
              state: 'open',
              merged: false,
              headRef: 'adamant/run-pub-open',
              headSha: HEAD_SHA,
              headRepoFullName: 'octo/repo',
            }
          }
          await injector.check('github.api.request', { runId: 'run-pub-outage' })
          throw new Error('unreachable')
        },
        settleHitlMerge: async (id) => {
          settled.push(id)
        },
        revertClaim: async (id) => {
          reverted.push(id)
        },
      },
    )

    assert.deepEqual(settled, ['run-pub-merged'])
    assert.deepEqual(reverted, ['run-pub-open', 'run-pub-orphan'])
    assert.ok(logs.some((l) => l.includes('GitHub could not be read:run-pub-outage')))
  })

  it('ends abandoned long-running jobs as failed with cleared lease state via failAbandonedRuns', async () => {
    const updatedSets: Array<Record<string, unknown>> = []
    const insertedAudits: Array<Record<string, unknown>> = []

    const db = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
        cb({
          update: () => ({
            set: (values: Record<string, unknown>) => {
              updatedSets.push(values)
              return {
                where: () => ({
                  returning: async () => [{ id: 'run-abandoned-1' }, { id: 'run-abandoned-2' }],
                }),
              }
            },
          }),
          insert: () => ({
            values: async (rows: Array<Record<string, unknown>>) => {
              insertedAudits.push(...rows)
            },
          }),
        }),
    } as unknown as Db

    const endedCount = await failAbandonedRuns(
      db,
      ABANDONED_RUN_AGE_MS,
      new Date('2026-11-30T12:00:00Z'),
    )
    assert.equal(endedCount, 2)
    assert.equal(updatedSets[0]?.status, 'failed')
    assert.equal(updatedSets[0]?.leaseOwner, null)
    assert.equal(updatedSets[0]?.leaseToken, null)
    assert.equal(updatedSets[0]?.leasedUntil, null)
    assert.equal(insertedAudits.length, 2)
    assert.ok(insertedAudits.every((a) => a.eventType === 'run.failed'))
  })

  it('resumes untestedCandidate cleanly without extra model synthesis and prevents duplicate rejected patch replay', async () => {
    const run: HealRun = {
      runId: 'run-restart-candidate',
      baseSha: BASE_SHA,
      repositoryId: 'repo-1',
      ...REPO,
      kind: 'ci',
    }

    // Part 1: Resuming with an untested candidate consumes it cleanly with ZERO extra repair inference calls
    let repairCalls = 0
    let sandboxCalls = 0
    const recorder1 = createMemoryRecorder()
    const graph1 = compileHealGraph({
      git: baseGit(),
      sandbox: {
        runValidation: async () => {
          sandboxCalls += 1
          return { verdict: 'pass', commands: ['node --test'], exitCode: 0, output: 'ok' }
        },
      },
      recorder: recorder1,
      autoMerge: async () => false,
      repair: {
        repair: async () => {
          repairCalls += 1
          return { diagnosis: 'extra', plan: 'extra', patch: VALID_PATCH }
        },
      },
    })

    const out = await graph1.invoke(
      initialState(run, {
        attemptNumber: 1,
        patch: VALID_PATCH,
        diagnosis: 'stored diagnosis',
        plan: 'stored plan',
      }),
    )
    assert.equal(out.status, 'awaiting_hitl')
    assert.equal(repairCalls, 0)
    assert.equal(sandboxCalls, 1)
    assert.equal(
      recorder1.audits.some((a) => a.eventType === 'run.candidate_resumed'),
      true,
    )

    // Part 2: Restart carrying candidateHashes from an earlier rejected candidate blocks duplicate sandbox work
    const normalized = normalizePatch(VALID_PATCH)
    const rejectedHash = createHash('sha256').update(normalized).digest('hex')
    let dupSandboxCalls = 0
    const recorder2 = createMemoryRecorder()
    const graph2 = compileHealGraph({
      git: baseGit(),
      sandbox: {
        runValidation: async () => {
          dupSandboxCalls += 1
          return { verdict: 'pass', commands: ['node --test'], exitCode: 0, output: 'ok' }
        },
      },
      recorder: recorder2,
      repair: {
        repair: async () => ({ diagnosis: 'dup', plan: 'dup', patch: VALID_PATCH }),
      },
    })

    const dupOut = await graph2.invoke(
      initialState({
        ...run,
        runId: 'run-restart-dup',
        candidateHashes: [rejectedHash],
        previous: {
          attemptNumber: 1,
          patch: VALID_PATCH,
          outcome: 'failed_validation',
          reason: 'sandbox fail',
        },
      }),
    )
    assert.equal(dupOut.status, 'failed')
    assert.equal(dupSandboxCalls, 0)
    assert.ok(recorder2.patches.every((p) => p.outcome === 'generation_error'))
  })
})
