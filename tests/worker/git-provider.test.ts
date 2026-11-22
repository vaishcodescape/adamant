import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createGitHubGitProvider } from '../../server/worker/git-provider.ts'
import { type ConflictRepair } from '@adamant/contract'
import { type GitWorkspace } from '../../server/worker/git.ts'
import { type GitHubClient } from '../../server/worker/github.ts'

const REPAIR: ConflictRepair = {
  prNumber: 7,
  sourceBranch: 'feature',
  targetBranch: 'main',
  sourceSha: 'a'.repeat(40),
  targetSha: 'b'.repeat(40),
}

function providerWithMergeable(
  mergeable: boolean | null | undefined,
  { state = 'open', merged = false, repair = REPAIR } = {},
): { provider: ReturnType<typeof createGitHubGitProvider>; prCalls: number[] } {
  const prCalls: number[] = []
  const github = {
    pullRequestState: async () => {
      prCalls.push(prCalls.length + 1)
      return {
        state,
        merged,
        headRef: 'feature',
        headSha: 'a'.repeat(40),
        headRepoFullName: 'acme/eval',
        mergeable,
      }
    },
  } as unknown as GitHubClient

  return {
    provider: createGitHubGitProvider(
      {
        runId: 'run-1',
        owner: 'acme',
        name: 'eval',
        installationId: 'inst-1',
        baseSha: 'b'.repeat(40),
        conflictRepair: repair,
      },
      {} as unknown as GitWorkspace,
      github,
    ),
    prCalls,
  }
}

describe('GitHub-backed GitProvider conflict re-check', () => {
  it('returns false when GitHub reports the PR merges cleanly (mergeable: true)', async () => {
    const { provider, prCalls } = providerWithMergeable(true)

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, false)
    assert.deepEqual(prCalls, [1])
  })

  it('returns true when GitHub reports the PR still conflicts (mergeable: false)', async () => {
    const { provider, prCalls } = providerWithMergeable(false)

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, true)
    assert.deepEqual(prCalls, [1])
  })

  it('throws and fails closed when GitHub has not evaluated the merge state (mergeable: null)', async () => {
    const { provider, prCalls } = providerWithMergeable(null)

    await assert.rejects(provider.conflictStillActive(), /mergeable is null/)
    assert.deepEqual(prCalls, [1])
  })

  it('throws and fails closed when GitHub omits the mergeable field (mergeable: undefined)', async () => {
    const { provider, prCalls } = providerWithMergeable(undefined)

    await assert.rejects(provider.conflictStillActive(), /mergeable is undefined/)
    assert.deepEqual(prCalls, [1])
  })

  it('returns false without reading mergeable once the PR is merged or closed', async () => {
    for (const pr of [
      { state: 'closed', merged: true },
      { state: 'closed', merged: false },
    ]) {
      const { provider, prCalls } = providerWithMergeable(null, pr)

      assert.equal(await provider.conflictStillActive(), false)
      assert.deepEqual(prCalls, [1])
    }
  })

  it('returns true for two branches merged with no pull request, without asking GitHub', async () => {
    const branches: ConflictRepair = {
      sourceBranch: REPAIR.sourceBranch,
      targetBranch: REPAIR.targetBranch,
      sourceSha: REPAIR.sourceSha,
      targetSha: REPAIR.targetSha,
    }
    const { provider, prCalls } = providerWithMergeable(null, { repair: branches })

    assert.equal(await provider.conflictStillActive(), true)
    assert.deepEqual(prCalls, [])
  })

  it('throws when conflictStillActive is called on a run with no conflict repair', async () => {
    const provider = createGitHubGitProvider(
      {
        runId: 'run-1',
        owner: 'acme',
        name: 'eval',
        installationId: 'inst-1',
        baseSha: 'b'.repeat(40),
      },
      {} as unknown as GitWorkspace,
      {} as unknown as GitHubClient,
    )

    await assert.rejects(provider.conflictStillActive(), /no conflict repair/)
  })
})
