import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type ConflictRefusalReason, type ConflictRepair } from '@adamant/contract'
import {
  conflictIdempotencyKey,
  conflictRequestStep,
  type ConflictRequestGitHub,
  type ConflictRequestStore,
  type PendingConflictRequest,
} from '../../server/worker/conflicts.ts'
import { type PullRequestConflictState } from '../../server/worker/github.ts'

const REQUEST_ID = '00000000-0000-4000-8000-0000000000c1'
const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)

function pending(overrides: Partial<PendingConflictRequest> = {}): PendingConflictRequest {
  return {
    id: REQUEST_ID,
    repositoryId: '00000000-0000-4000-8000-000000000001',
    requestedByUserId: '00000000-0000-4000-8000-0000000000a1',
    prNumber: 12,
    sourceBranch: null,
    targetBranch: null,
    installationId: '77',
    owner: 'acme',
    name: 'widgets',
    ...overrides,
  }
}

function pullRequest(overrides: Partial<PullRequestConflictState> = {}): PullRequestConflictState {
  return {
    state: 'OPEN',
    isCrossRepository: false,
    mergeable: 'CONFLICTING',
    headRefName: 'feature',
    headRefOid: HEAD,
    baseRefName: 'main',
    baseRefOid: BASE,
    ...overrides,
  }
}

function fakeStore(request: PendingConflictRequest | null) {
  const queued: Array<{ repair: ConflictRepair; key: string }> = []
  const refused: Array<{ reason: ConflictRefusalReason; known: unknown }> = []
  const store: ConflictRequestStore = {
    load: async () => request,
    queue: async (_request, repair, key) => {
      queued.push({ repair, key })
      return { status: 'queued', runId: 'run-1' }
    },
    refuse: async (_id, reason, known) => {
      refused.push({ reason, known })
    },
  }
  return { store, queued, refused }
}

function fakeGitHub(
  options: {
    pr?: PullRequestConflictState | null
    heads?: Record<string, string | null>
    compare?: { aheadBy: number; behindBy: number }
    fail?: Error
  } = {},
) {
  const calls: string[] = []
  const github: ConflictRequestGitHub = {
    pullRequestForConflict: async ({ prNumber }) => {
      calls.push(`pr:${String(prNumber)}`)
      if (options.fail) throw options.fail
      return options.pr === undefined ? pullRequest() : options.pr
    },
    branchHead: async ({ branch }) => {
      calls.push(`head:${branch}`)
      if (options.fail) throw options.fail
      return options.heads?.[branch] ?? null
    },
    compareCommits: async ({ base, head }) => {
      calls.push(`compare:${base.slice(0, 1)}...${head.slice(0, 1)}`)
      return options.compare ?? { aheadBy: 2, behindBy: 3 }
    },
  }
  return { github, calls }
}

describe('conflict request job', () => {
  it("queues a conflicting pull request's heal with the sync's own key", async () => {
    const { store, queued, refused } = fakeStore(pending())
    const { github } = fakeGitHub()

    const outcome = await conflictRequestStep({ requestId: REQUEST_ID }, { store, github })

    assert.deepEqual(outcome, { status: 'queued', runId: 'run-1' })
    assert.equal(refused.length, 0)
    assert.deepEqual(queued[0]?.repair, {
      prNumber: 12,
      sourceBranch: 'feature',
      sourceSha: HEAD,
      targetBranch: 'main',
      targetSha: BASE,
    })
    // The sync queues `conflict:<pr>:<head>:<base>`, so a click and the sync never heal it twice.
    assert.equal(queued[0]?.key, `conflict:12:${HEAD}:${BASE}`)
  })

  for (const [name, pr, reason] of [
    ['a missing pull request', null, 'not_found'],
    ['a merged pull request', pullRequest({ state: 'MERGED' }), 'not_open'],
    ["a fork's pull request", pullRequest({ isCrossRepository: true }), 'cross_repository'],
    ["Adamant's own heal branch", pullRequest({ headRefName: 'adamant/run-9' }), 'unsupported'],
    ['a pull request with no conflicts', pullRequest({ mergeable: 'MERGEABLE' }), 'no_conflict'],
    ['a pull request GitHub is still checking', pullRequest({ mergeable: 'UNKNOWN' }), 'checking'],
  ] as const) {
    it(`refuses ${name} as ${reason}`, async () => {
      const { store, queued, refused } = fakeStore(pending())
      const { github } = fakeGitHub({ pr })

      const outcome = await conflictRequestStep({ requestId: REQUEST_ID }, { store, github })

      assert.deepEqual(outcome, { status: 'refused', reason })
      assert.equal(queued.length, 0)
      assert.equal(refused[0]?.reason, reason)
    })
  }

  it('keeps what GitHub said on a refused pull request, so the app can show the branches', async () => {
    const { store, refused } = fakeStore(pending())
    const { github } = fakeGitHub({ pr: pullRequest({ mergeable: 'MERGEABLE' }) })

    await conflictRequestStep({ requestId: REQUEST_ID }, { store, github })

    assert.deepEqual(refused[0]?.known, {
      sourceBranch: 'feature',
      sourceSha: HEAD,
      targetBranch: 'main',
      targetSha: BASE,
    })
  })

  it('queues two diverged branches with no pull request between them', async () => {
    const request = pending({ prNumber: null, sourceBranch: 'feature', targetBranch: 'main' })
    const { store, queued } = fakeStore(request)
    const { github, calls } = fakeGitHub({ heads: { feature: HEAD, main: BASE } })

    const outcome = await conflictRequestStep({ requestId: REQUEST_ID }, { store, github })

    assert.deepEqual(outcome, { status: 'queued', runId: 'run-1' })
    assert.deepEqual(queued[0]?.repair, {
      sourceBranch: 'feature',
      sourceSha: HEAD,
      targetBranch: 'main',
      targetSha: BASE,
    })
    assert.match(
      queued[0]?.key ?? '',
      new RegExp(`^conflict:branches:[0-9a-f]{16}:${HEAD}:${BASE}$`),
    )
    assert.ok(calls.includes('compare:a...b'))
  })

  it('refuses branches where one already contains the other: nothing can conflict', async () => {
    for (const compare of [
      { aheadBy: 0, behindBy: 4 },
      { aheadBy: 4, behindBy: 0 },
    ]) {
      const request = pending({ prNumber: null, sourceBranch: 'feature', targetBranch: 'main' })
      const { store, queued, refused } = fakeStore(request)
      const { github } = fakeGitHub({ heads: { feature: HEAD, main: BASE }, compare })

      await conflictRequestStep({ requestId: REQUEST_ID }, { store, github })

      assert.equal(queued.length, 0)
      assert.equal(refused[0]?.reason, 'no_conflict')
    }
  })

  it('refuses a branch that does not exist without comparing', async () => {
    const request = pending({ prNumber: null, sourceBranch: 'gone', targetBranch: 'main' })
    const { store, refused } = fakeStore(request)
    const { github, calls } = fakeGitHub({ heads: { main: BASE } })

    await conflictRequestStep({ requestId: REQUEST_ID }, { store, github })

    assert.equal(refused[0]?.reason, 'not_found')
    assert.ok(!calls.some((call) => call.startsWith('compare')))
  })

  it('records unavailable when GitHub cannot be read, instead of leaving it requested', async () => {
    const { store, refused } = fakeStore(pending())
    const errors: string[] = []
    const { github } = fakeGitHub({ fail: new Error('GitHub POST /graphql failed: 502') })

    const outcome = await conflictRequestStep(
      { requestId: REQUEST_ID },
      { store, github, logger: { error: (message) => errors.push(message) } },
    )

    assert.deepEqual(outcome, { status: 'refused', reason: 'unavailable' })
    assert.equal(refused[0]?.reason, 'unavailable')
    assert.equal(errors.length, 1)
  })

  it('records unavailable when the heal cannot be queued, instead of leaving it requested', async () => {
    const { store, refused } = fakeStore(pending())
    store.queue = async () => {
      throw new Error('deadlock detected')
    }
    const errors: string[] = []
    const { github } = fakeGitHub()

    const outcome = await conflictRequestStep(
      { requestId: REQUEST_ID },
      { store, github, logger: { error: (message) => errors.push(message) } },
    )

    assert.deepEqual(outcome, { status: 'refused', reason: 'unavailable' })
    assert.equal(refused[0]?.reason, 'unavailable')
    assert.equal(errors.length, 1)
  })

  it('records unavailable when the GitHub App is not configured', async () => {
    const { store, refused } = fakeStore(pending())
    await conflictRequestStep({ requestId: REQUEST_ID }, { store, github: null })
    assert.equal(refused[0]?.reason, 'unavailable')
  })

  it('does nothing for a request already answered (a repeated job)', async () => {
    const { store, queued, refused } = fakeStore(null)
    const { github, calls } = fakeGitHub()

    assert.equal(await conflictRequestStep({ requestId: REQUEST_ID }, { store, github }), null)
    assert.equal(calls.length + queued.length + refused.length, 0)
  })

  it('refuses a payload that is not a request id', async () => {
    const { store } = fakeStore(pending())
    await assert.rejects(conflictRequestStep({ requestId: 'x' }, { store, github: null }))
  })

  it('keys two branch pairs at the same commits apart', () => {
    const repair = { sourceSha: HEAD, targetSha: BASE }
    const a = conflictIdempotencyKey({ ...repair, sourceBranch: 'one', targetBranch: 'main' })
    const b = conflictIdempotencyKey({ ...repair, sourceBranch: 'two', targetBranch: 'main' })
    assert.notEqual(a, b)
    assert.ok(a.length <= 255)
  })
})
