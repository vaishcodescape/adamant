import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createGitHubGitProvider } from '../../server/worker/git-provider.ts'
import { type ConflictRepair } from '@adamant/contract'
import { type GitWorkspace } from '../../server/worker/git.ts'
import { type GitHubClient, GitHubApiError } from '../../server/worker/github.ts'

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

function providerWithSequence(
  responses: Array<{ mergeable?: boolean | null; error?: Error; state?: string; merged?: boolean }>,
): { provider: ReturnType<typeof createGitHubGitProvider>; prCalls: number[] } {
  const prCalls: number[] = []
  let index = 0
  const github = {
    pullRequestState: async () => {
      prCalls.push(prCalls.length + 1)
      const response = responses[index++] ?? { mergeable: true, state: 'open', merged: false }
      if (response.error) throw response.error
      // Use explicit property access to preserve null for mergeable
      const mergeable = response.mergeable !== undefined ? response.mergeable : true
      return {
        state: response.state ?? 'open',
        merged: response.merged ?? false,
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
        conflictRepair: REPAIR,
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

  it('retries on transient failure (429) then succeeds on second attempt', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(429, 'GitHub GET /repos/acme/eval/pulls/7 failed: 429') },
      { mergeable: true },
    ])

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, false)
    assert.deepEqual(prCalls, [1, 2])
  })

  it('retries on transient 5xx failure then succeeds on third attempt', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(500, 'GitHub GET /repos/acme/eval/pulls/7 failed: 500') },
      { error: new GitHubApiError(503, 'GitHub GET /repos/acme/eval/pulls/7 failed: 503') },
      { mergeable: false },
    ])

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, true)
    assert.deepEqual(prCalls, [1, 2, 3])
  })

  it('retries on secondary rate limit (403) then succeeds', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(403, 'secondary rate limit exceeded') },
      { mergeable: true },
    ])

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, false)
    assert.deepEqual(prCalls, [1, 2])
  })

  it('retries on transient network error (TypeError) then succeeds', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new TypeError('fetch failed') },
      { mergeable: true },
    ])

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, false)
    assert.deepEqual(prCalls, [1, 2])
  })

  it('retries on timeout (DOMException AbortError) then succeeds', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new DOMException('The operation was aborted.', 'AbortError') },
      { mergeable: false },
    ])

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, true)
    assert.deepEqual(prCalls, [1, 2])
  })

  it('retries on timeout (DOMException TimeoutError) then succeeds', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new DOMException('The operation timed out.', 'TimeoutError') },
      { mergeable: false },
    ])

    const stillActive = await provider.conflictStillActive()

    assert.equal(stillActive, true)
    assert.deepEqual(prCalls, [1, 2])
  })

  it('exhausts retries on persistent transient failures and propagates error', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(429, 'GitHub GET /repos/acme/eval/pulls/7 failed: 429') },
      { error: new GitHubApiError(429, 'GitHub GET /repos/acme/eval/pulls/7 failed: 429') },
      { error: new GitHubApiError(429, 'GitHub GET /repos/acme/eval/pulls/7 failed: 429') },
    ])

    await assert.rejects(
      provider.conflictStillActive(),
      /GitHub GET \/repos\/acme\/eval\/pulls\/7 failed: 429/,
    )
    assert.deepEqual(prCalls, [1, 2, 3])
  })

  it('does not retry on non-retryable 403 (permission denied)', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(403, 'permission denied') },
    ])

    await assert.rejects(provider.conflictStillActive(), /permission denied/)
    assert.deepEqual(prCalls, [1])
  })

  it('does not retry on non-retryable 401 (authentication failure)', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(401, 'bad credentials') },
    ])

    await assert.rejects(provider.conflictStillActive(), /bad credentials/)
    assert.deepEqual(prCalls, [1])
  })

  it('does not retry on non-retryable 404 (not found)', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(404, 'not found') },
    ])

    await assert.rejects(provider.conflictStillActive(), /not found/)
    assert.deepEqual(prCalls, [1])
  })

  it('does not retry on non-retryable 422 (unprocessable entity)', async () => {
    const { provider, prCalls } = providerWithSequence([
      { error: new GitHubApiError(422, 'validation failed') },
    ])

    await assert.rejects(provider.conflictStillActive(), /validation failed/)
    assert.deepEqual(prCalls, [1])
  })

  it('returns false for closed PR without checking mergeable', async () => {
    const { provider, prCalls } = providerWithSequence([
      { state: 'closed', merged: false, mergeable: null },
    ])

    assert.equal(await provider.conflictStillActive(), false)
    assert.deepEqual(prCalls, [1])
  })

  it('returns false for merged PR without checking mergeable', async () => {
    const { provider, prCalls } = providerWithSequence([
      { state: 'closed', merged: true, mergeable: null },
    ])

    assert.equal(await provider.conflictStillActive(), false)
    assert.deepEqual(prCalls, [1])
  })
})
