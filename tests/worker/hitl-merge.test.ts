import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  hitlMergeStep,
  sweepPublishingRuns,
  type HitlMergeDependencies,
  type HitlMergeHelpers,
} from '../../server/worker/index.ts'
import {
  claimForMerge,
  recoverPublishingRun,
  type HitlMergeInput,
} from '../../server/worker/runs.ts'
import { type Db } from '../../server/db/client.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const RUN_ID = '00000000-0000-0000-0000-000000000001'

const BASE_INPUT: HitlMergeInput = {
  runId: RUN_ID,
  owner: 'acme',
  name: 'demo',
  installationId: '42',
  prNumber: 7,
  headRef: `adamant/${RUN_ID}`,
  headSha: 'deadbeef'.repeat(5),
  candidateHash: 'cafebabe'.repeat(5),
  baseSha: 'aabbccdd'.repeat(5),
}

const helpers: HitlMergeHelpers = {
  logger: {
    info: () => {},
  },
}

function deps(overrides: Partial<HitlMergeDependencies> = {}): HitlMergeDependencies {
  return {
    claimForMerge: async () => BASE_INPUT,
    settleHitlMerge: async () => {},
    revertClaim: async () => {},
    mergePr: async () => {},
    pullRequestState: async () => ({
      state: 'open',
      merged: false,
      headRef: BASE_INPUT.headRef,
      headSha: BASE_INPUT.headSha,
      headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
    }),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('hitlMergeStep', () => {
  // 1. Happy path: active approval, PR open, merge succeeds → settled
  it('settles the run after a successful merge', async () => {
    const settled: string[] = []
    const merged: string[] = []

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        settleHitlMerge: async (runId) => {
          settled.push(runId)
        },
        mergePr: async ({ runId: r }) => {
          merged.push(r)
        },
      }),
    )

    assert.deepEqual(merged, [RUN_ID])
    assert.deepEqual(settled, [RUN_ID])
  })

  // 2. claimForMerge returns null → exits cleanly, no merge
  it('exits cleanly when no eligible run or approval exists', async () => {
    let mergeCount = 0
    let settleCount = 0

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        claimForMerge: async () => null,
        mergePr: async () => {
          mergeCount += 1
        },
        settleHitlMerge: async () => {
          settleCount += 1
        },
      }),
    )

    assert.equal(mergeCount, 0, 'merge must not be called')
    assert.equal(settleCount, 0, 'settle must not be called')
  })

  // 3. Invalid approval (wrong version) → claimForMerge returns null → exits cleanly
  it('exits cleanly when the approval version does not match the run version', async () => {
    // claimForMerge already computes this check and returns null — the step sees null.
    let mergeCount = 0
    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        claimForMerge: async () => null,
        mergePr: async () => {
          mergeCount += 1
        },
      }),
    )
    assert.equal(mergeCount, 0)
  })

  // 4. PR state is closed (not merged) → revertClaim called, throws
  it('reverts claim and throws when PR is closed but not merged', async () => {
    const reverted: string[] = []

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            pullRequestState: async () => ({
              state: 'closed',
              merged: false,
              headRef: BASE_INPUT.headRef,
              headSha: BASE_INPUT.headSha,
              headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
            }),
            revertClaim: async (runId) => {
              reverted.push(runId)
            },
          }),
        ),
      /closed/,
    )

    assert.deepEqual(reverted, [RUN_ID])
  })

  // 5. PR already merged (crash recovery) → settleHitlMerge called, mergePr NOT called
  it('settles without calling mergePr when PR is already merged', async () => {
    const settled: string[] = []
    let mergeCount = 0

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        pullRequestState: async () => ({
          state: 'closed',
          merged: true,
          headRef: BASE_INPUT.headRef,
          headSha: BASE_INPUT.headSha,
          headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
        }),
        settleHitlMerge: async (runId) => {
          settled.push(runId)
        },
        mergePr: async () => {
          mergeCount += 1
        },
      }),
    )

    assert.deepEqual(settled, [RUN_ID], 'settle must be called')
    assert.equal(mergeCount, 0, 'merge must not be called on an already-merged PR')
  })

  // 6. A failed merge is settled only when a fresh read shows the approved PR merged.
  it('settles when a failed merge is followed by a read of the merged approved PR', async () => {
    let reads = 0
    const settled: string[] = []
    const open = {
      state: 'open',
      merged: false,
      headRef: BASE_INPUT.headRef,
      headSha: BASE_INPUT.headSha,
      headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
    }
    const merged = { ...open, state: 'closed', merged: true }

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        pullRequestState: async () => {
          reads += 1
          return reads === 1 ? open : merged
        },
        mergePr: async () => {
          throw new Error('socket hang up')
        },
        settleHitlMerge: async (runId) => {
          settled.push(runId)
        },
      }),
    )

    assert.deepEqual(settled, [RUN_ID])
  })

  it('does not treat the words "it is merged" as success when the PR is still open', async () => {
    const settled: string[] = []
    const reverted: string[] = []

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            mergePr: async () => {
              throw new Error('Refusing to merge PR #7: it is merged.')
            },
            settleHitlMerge: async (runId) => {
              settled.push(runId)
            },
            revertClaim: async (runId) => {
              reverted.push(runId)
            },
          }),
        ),
      /it is merged/,
    )

    assert.deepEqual(settled, [])
    assert.deepEqual(reverted, [RUN_ID])
  })

  // 7. mergePr throws transient error → revertClaim called, error rethrown
  it('reverts claim and rethrows on a transient merge error', async () => {
    const reverted: string[] = []

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            mergePr: async () => {
              throw new Error('502 Bad Gateway')
            },
            revertClaim: async (runId) => {
              reverted.push(runId)
            },
          }),
        ),
      /502/,
    )

    assert.deepEqual(reverted, [RUN_ID])
  })

  // 8. PR state is 'open' but mergePr throws transient error → revert happens
  it('does not call settle when mergePr throws a non-idempotent error', async () => {
    const settled: string[] = []

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            mergePr: async () => {
              throw new Error('GitHub unavailable')
            },
            settleHitlMerge: async (runId) => {
              settled.push(runId)
            },
          }),
        ),
      /GitHub unavailable/,
    )

    assert.deepEqual(settled, [], 'settle must not be called after a transient failure')
  })

  // 9. Happy path passes correct headRef and headSha to mergePr
  it('passes headRef and headSha from claimForMerge to mergePr', async () => {
    const mergeArgs: Parameters<HitlMergeDependencies['mergePr']>[0][] = []

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        mergePr: async (args) => {
          mergeArgs.push(args)
        },
      }),
    )

    assert.equal(mergeArgs.length, 1)
    assert.equal(mergeArgs[0]?.headRef, `adamant/${RUN_ID}`)
    assert.equal(mergeArgs[0]?.headSha, BASE_INPUT.headSha)
    assert.equal(mergeArgs[0]?.prNumber, BASE_INPUT.prNumber)
  })

  // 10. claimForMerge returns null but run is in publishing → crash recovery path settles
  it('recovers a publishing run by settling when PR is already merged', async () => {
    const settled: string[] = []
    let mergeCount = 0

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        // Simulate: original claim succeeded (run is publishing) but claimForMerge
        // returns null on the retry because status is no longer awaiting_hitl.
        claimForMerge: async () => null,
        recoverPublishingRun: async () => BASE_INPUT,
        pullRequestState: async () => ({
          state: 'closed',
          merged: true,
          headRef: BASE_INPUT.headRef,
          headSha: BASE_INPUT.headSha,
          headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
        }),
        settleHitlMerge: async (runId) => {
          settled.push(runId)
        },
        mergePr: async () => {
          mergeCount += 1
        },
      }),
    )

    assert.deepEqual(settled, [RUN_ID], 'settle must be called via recovery path')
    assert.equal(mergeCount, 0, 'merge must not be called on an already-merged PR')
  })

  // 11. claimForMerge returns null and recoverPublishingRun returns null → skipped
  it('exits cleanly when both claimForMerge and recovery return null', async () => {
    let settleCount = 0
    let mergeCount = 0

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        claimForMerge: async () => null,
        recoverPublishingRun: async () => null,
        settleHitlMerge: async () => {
          settleCount += 1
        },
        mergePr: async () => {
          mergeCount += 1
        },
      }),
    )

    assert.equal(settleCount, 0, 'settle must not be called')
    assert.equal(mergeCount, 0, 'merge must not be called')
  })

  // 12. settleHitlMerge is called only once even if pullRequestState says merged
  //     on the crash-recovery path (idempotency)
  it('does not double-settle when recovery path finds PR already merged', async () => {
    const settled: string[] = []

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        claimForMerge: async () => null,
        recoverPublishingRun: async () => BASE_INPUT,
        pullRequestState: async () => ({
          state: 'closed',
          merged: true,
          headRef: BASE_INPUT.headRef,
          headSha: BASE_INPUT.headSha,
          headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
        }),
        settleHitlMerge: async (runId) => {
          settled.push(runId)
        },
      }),
    )

    // settleHitlMerge itself is idempotent (it checks the row); the step
    // must call it exactly once — not zero, not twice.
    assert.equal(settled.length, 1)
    assert.equal(settled[0], RUN_ID)
  })

  // 13. Recovery path: PR is still open → merge proceeds and settles
  it('merges and settles via recovery path when PR is still open', async () => {
    const settled: string[] = []
    const merged: string[] = []

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        claimForMerge: async () => null,
        recoverPublishingRun: async () => BASE_INPUT,
        pullRequestState: async () => ({
          state: 'open',
          merged: false,
          headRef: BASE_INPUT.headRef,
          headSha: BASE_INPUT.headSha,
          headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
        }),
        mergePr: async ({ runId: r }) => {
          merged.push(r)
        },
        settleHitlMerge: async (runId) => {
          settled.push(runId)
        },
      }),
    )

    assert.deepEqual(merged, [RUN_ID])
    assert.deepEqual(settled, [RUN_ID])
  })

  // 14. claimForMerge returns null, no recoverPublishingRun dep → exits cleanly
  it('exits cleanly when recoverPublishingRun is not provided and claim returns null', async () => {
    let settleCount = 0

    await hitlMergeStep(
      { runId: RUN_ID },
      helpers,
      deps({
        claimForMerge: async () => null,
        // recoverPublishingRun deliberately omitted
        settleHitlMerge: async () => {
          settleCount += 1
        },
      }),
    )

    assert.equal(settleCount, 0)
  })

  // 15. settleHitlMerge not called when PR is closed (not merged) in recovery path
  it('reverts and throws in recovery path when PR is closed but not merged', async () => {
    const reverted: string[] = []

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            claimForMerge: async () => null,
            recoverPublishingRun: async () => BASE_INPUT,
            pullRequestState: async () => ({
              state: 'closed',
              merged: false,
              headRef: BASE_INPUT.headRef,
              headSha: BASE_INPUT.headSha,
              headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
            }),
            revertClaim: async (runId) => {
              reverted.push(runId)
            },
          }),
        ),
      /closed/,
    )

    assert.deepEqual(reverted, [RUN_ID])
  })

  // 16. Recovery path: wrong head branch → fails closed, reverts claim, does not settle
  it('recovery fails closed and reverts when already-merged PR has wrong head branch', async () => {
    const reverted: string[] = []
    let settleCount = 0

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            claimForMerge: async () => null,
            recoverPublishingRun: async () => BASE_INPUT,
            pullRequestState: async () => ({
              state: 'closed',
              merged: true,
              headRef: 'refs/heads/untrusted-branch',
              headSha: BASE_INPUT.headSha,
              headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
            }),
            revertClaim: async (runId) => {
              reverted.push(runId)
            },
            settleHitlMerge: async () => {
              settleCount += 1
            },
          }),
        ),
      /identity mismatch/,
    )

    assert.deepEqual(reverted, [RUN_ID])
    assert.equal(settleCount, 0, 'must not settle on headRef mismatch')
  })

  // 17. Recovery path: wrong head SHA → fails closed, reverts claim, does not settle
  it('recovery fails closed and reverts when already-merged PR has wrong head SHA', async () => {
    const reverted: string[] = []
    let settleCount = 0

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            claimForMerge: async () => null,
            recoverPublishingRun: async () => BASE_INPUT,
            pullRequestState: async () => ({
              state: 'closed',
              merged: true,
              headRef: BASE_INPUT.headRef,
              headSha: 'wrongsha00000000000000000000000000000000',
              headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
            }),
            revertClaim: async (runId) => {
              reverted.push(runId)
            },
            settleHitlMerge: async () => {
              settleCount += 1
            },
          }),
        ),
      /identity mismatch/,
    )

    assert.deepEqual(reverted, [RUN_ID])
    assert.equal(settleCount, 0, 'must not settle on headSha mismatch')
  })

  // 18. Recovery path: wrong repository → fails closed, reverts claim, does not settle
  it('recovery fails closed and reverts when already-merged PR has wrong repository', async () => {
    const reverted: string[] = []
    let settleCount = 0

    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          helpers,
          deps({
            claimForMerge: async () => null,
            recoverPublishingRun: async () => BASE_INPUT,
            pullRequestState: async () => ({
              state: 'closed',
              merged: true,
              headRef: BASE_INPUT.headRef,
              headSha: BASE_INPUT.headSha,
              headRepoFullName: 'other-org/other-repo',
            }),
            revertClaim: async (runId) => {
              reverted.push(runId)
            },
            settleHitlMerge: async () => {
              settleCount += 1
            },
          }),
        ),
      /identity mismatch/,
    )

    assert.deepEqual(reverted, [RUN_ID])
    assert.equal(settleCount, 0, 'must not settle on repository mismatch')
  })
})

describe('claimForMerge', () => {
  function makeMockDb(options: {
    runRepositoryId: string
    pubRepositoryId: string
    verdict?: string
  }): Db {
    let selectIndex = 0
    const tx = {
      execute: async () => [],
      select: () => {
        selectIndex += 1
        const current = selectIndex
        const queryBuilder = {
          from: () => queryBuilder,
          innerJoin: () => queryBuilder,
          where: () => queryBuilder,
          orderBy: () => queryBuilder,
          limit: async () => {
            if (current === 1) {
              return [
                {
                  status: 'awaiting_hitl',
                  version: 2,
                  repositoryId: options.runRepositoryId,
                  owner: 'acme',
                  name: 'demo',
                  installationId: 42,
                },
              ]
            }
            if (current === 2) {
              return [
                {
                  runVersion: 2,
                  candidateHash: 'hash-abc',
                  baseSha: 'sha-base',
                },
              ]
            }
            if (current === 3) {
              return [
                {
                  prNumber: 7,
                  headSha: 'sha-head',
                  candidateHash: 'hash-abc',
                  baseSha: 'sha-base',
                  repositoryId: options.pubRepositoryId,
                },
              ]
            }
            if (current === 4) {
              return [{ verdict: options.verdict ?? 'pass' }]
            }
            return []
          },
        }
        return queryBuilder
      },
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [{ id: RUN_ID }],
          }),
        }),
      }),
    }

    return {
      transaction: async <T>(callback: (trx: unknown) => Promise<T>): Promise<T> => {
        return callback(tx)
      },
    } as unknown as Db
  }

  it('fails closed and returns null when prPublications.repositoryId does not match runs.repositoryId', async () => {
    const fakeDb = makeMockDb({
      runRepositoryId: '00000000-0000-0000-0000-000000000001',
      pubRepositoryId: '00000000-0000-0000-0000-000000000002', // Mismatch!
    })

    const result = await claimForMerge(fakeDb, RUN_ID)
    assert.equal(result, null, 'claimForMerge must return null on repositoryId mismatch')
  })

  it('returns HitlMergeInput when repositoryId matches and all invariants hold', async () => {
    const fakeDb = makeMockDb({
      runRepositoryId: '00000000-0000-0000-0000-000000000001',
      pubRepositoryId: '00000000-0000-0000-0000-000000000001', // Match!
    })

    const result = await claimForMerge(fakeDb, RUN_ID)
    assert.ok(result !== null)
    assert.equal(result.runId, RUN_ID)
    assert.equal(result.owner, 'acme')
    assert.equal(result.name, 'demo')
    assert.equal(result.prNumber, 7)
    assert.equal(result.headSha, 'sha-head')
  })
})

describe('sweepPublishingRuns', () => {
  const merged = {
    state: 'closed',
    merged: true,
    headRef: BASE_INPUT.headRef,
    headSha: BASE_INPUT.headSha,
    headRepoFullName: `${BASE_INPUT.owner}/${BASE_INPUT.name}`,
  }

  it('settles a stuck run whose approved pull request is merged', async () => {
    const settled: string[] = []
    const reverted: string[] = []
    await sweepPublishingRuns([RUN_ID], {
      logger: helpers.logger,
      recoverPublishingRun: async () => BASE_INPUT,
      settleHitlMerge: async (runId) => {
        settled.push(runId)
      },
      revertClaim: async (runId) => {
        reverted.push(runId)
      },
      pullRequestState: async () => merged,
    })
    assert.deepEqual(settled, [RUN_ID])
    assert.deepEqual(reverted, [])
  })

  it('returns a stuck run to review when the pull request is not merged', async () => {
    const reverted: string[] = []
    await sweepPublishingRuns([RUN_ID], {
      logger: helpers.logger,
      recoverPublishingRun: async () => BASE_INPUT,
      settleHitlMerge: async () => {},
      revertClaim: async (runId) => {
        reverted.push(runId)
      },
      pullRequestState: async () => ({ ...merged, state: 'open', merged: false }),
    })
    assert.deepEqual(reverted, [RUN_ID])
  })

  it('reverts a stuck run that no longer has an approval to merge', async () => {
    const reverted: string[] = []
    await sweepPublishingRuns([RUN_ID], {
      logger: helpers.logger,
      recoverPublishingRun: async () => null,
      settleHitlMerge: async () => {},
      revertClaim: async (runId) => {
        reverted.push(runId)
      },
      pullRequestState: async () => merged,
    })
    assert.deepEqual(reverted, [RUN_ID])
  })

  it('leaves a stuck run alone when GitHub cannot be read', async () => {
    const reverted: string[] = []
    const settled: string[] = []
    await sweepPublishingRuns([RUN_ID], {
      logger: helpers.logger,
      recoverPublishingRun: async () => BASE_INPUT,
      settleHitlMerge: async (runId) => {
        settled.push(runId)
      },
      revertClaim: async (runId) => {
        reverted.push(runId)
      },
      pullRequestState: async () => {
        throw new Error('GitHub unavailable')
      },
    })
    assert.deepEqual(settled, [])
    assert.deepEqual(reverted, [])
  })
})

describe('recoverPublishingRun', () => {
  function makeMockDb(options: {
    runRepositoryId: string
    pubRepositoryId: string
    status?: string
  }): Db {
    let selectIndex = 0
    const tx = {
      select: () => {
        selectIndex += 1
        const current = selectIndex
        const queryBuilder = {
          from: () => queryBuilder,
          innerJoin: () => queryBuilder,
          where: () => queryBuilder,
          limit: async () => {
            if (current === 1) {
              return [
                {
                  status: options.status ?? 'publishing',
                  repositoryId: options.runRepositoryId,
                  owner: 'acme',
                  name: 'demo',
                  installationId: 42,
                },
              ]
            }
            if (current === 2) {
              return [
                {
                  candidateHash: 'hash-abc',
                  baseSha: 'sha-base',
                },
              ]
            }
            if (current === 3) {
              return [
                {
                  prNumber: 7,
                  headSha: 'sha-head',
                  repositoryId: options.pubRepositoryId,
                },
              ]
            }
            return []
          },
        }
        return queryBuilder
      },
    }

    return tx as unknown as Db
  }

  it('fails closed and returns null when prPublications.repositoryId does not match runs.repositoryId', async () => {
    const fakeDb = makeMockDb({
      runRepositoryId: '00000000-0000-0000-0000-000000000001',
      pubRepositoryId: '00000000-0000-0000-0000-000000000002', // Mismatch!
    })

    const result = await recoverPublishingRun(fakeDb, RUN_ID)
    assert.equal(result, null, 'recoverPublishingRun must return null on repositoryId mismatch')
  })

  it('returns HitlMergeInput when repositoryId matches', async () => {
    const fakeDb = makeMockDb({
      runRepositoryId: '00000000-0000-0000-0000-000000000001',
      pubRepositoryId: '00000000-0000-0000-0000-000000000001', // Match!
    })

    const result = await recoverPublishingRun(fakeDb, RUN_ID)
    assert.ok(result !== null)
    assert.equal(result.runId, RUN_ID)
    assert.equal(result.owner, 'acme')
    assert.equal(result.name, 'demo')
    assert.equal(result.prNumber, 7)
    assert.equal(result.headSha, 'sha-head')
  })
})
