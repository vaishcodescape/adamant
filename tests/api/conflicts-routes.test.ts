import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Hono, type MiddlewareHandler } from 'hono'
import {
  BranchNameSchema,
  ConflictResolutionSchema,
  ResolveConflictRequestSchema,
  type ConflictResolution,
  type ConflictSettings,
  type ResolveConflictRequest,
} from '@adamant/contract'
import { type AuthVariables } from '../../server/api/middleware/auth.ts'
import { createConflictsRoute } from '../../server/api/routes/conflicts.ts'
import { type ConflictStore } from '../../server/api/services/conflictStore.ts'

const USER = '00000000-0000-4000-8000-0000000000a1'
const REPO = '00000000-0000-4000-8000-000000000001'
const OTHER_REPO = '00000000-0000-4000-8000-000000000002'
const REQUEST_ID = '00000000-0000-4000-8000-0000000000c1'
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

function resolution(overrides: Partial<ConflictResolution> = {}): ConflictResolution {
  return {
    id: REQUEST_ID,
    repositoryId: REPO,
    trigger: 'manual',
    status: 'requested',
    prNumber: 12,
    sourceBranch: null,
    targetBranch: null,
    sourceSha: null,
    targetSha: null,
    reason: null,
    message: null,
    run: null,
    requestedAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    ...overrides,
  }
}

/** Only REPO is this user's. Records what the route asked of it. */
function fakeStore(options: { pending?: ConflictResolution; list?: ConflictResolution[] } = {}) {
  const requests: Array<{ repositoryId: string; userId: string; target: ResolveConflictRequest }> =
    []
  const saved: ConflictSettings[] = []
  let autoResolve = true
  const store: ConflictStore = {
    canAccess: async (_userId, repositoryId) => repositoryId === REPO,
    list: async () => options.list ?? [],
    pending: async () => options.pending ?? null,
    request: async (input) => {
      requests.push(input)
      return resolution(
        'prNumber' in input.target
          ? { prNumber: input.target.prNumber }
          : {
              prNumber: null,
              sourceBranch: input.target.sourceBranch,
              targetBranch: input.target.targetBranch,
            },
      )
    },
    settings: async () => ({ autoResolve }),
    setSettings: async (_repositoryId, settings) => {
      saved.push(settings)
      autoResolve = settings.autoResolve
    },
  }
  return { store, requests, saved }
}

const signedIn: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  c.set('userId', USER)
  c.set('sessionId', 'session-1')
  await next()
}
const noLimit: MiddlewareHandler = async (_c, next) => {
  await next()
}

function appFor(store: ConflictStore | undefined, limitResolves: MiddlewareHandler = noLimit) {
  const app = new Hono<{ Variables: AuthVariables }>()
  app.use('*', signedIn)
  app.route('', createConflictsRoute(store, { limitResolves }))
  return app
}

const post = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('merge-conflict routes', () => {
  it('lists the repository conflict requests with their heals', async () => {
    const listed = [
      resolution({
        status: 'queued',
        sourceBranch: 'feature',
        targetBranch: 'main',
        sourceSha: SHA_A,
        targetSha: SHA_B,
        run: { id: REQUEST_ID, status: 'running', prNumber: null, prUrl: null },
      }),
    ]
    const { store } = fakeStore({ list: listed })

    const res = await appFor(store).request(`/repositories/${REPO}/conflicts`)

    assert.equal(res.status, 200)
    const body = (await res.json()) as { conflicts: unknown[] }
    assert.deepEqual(body.conflicts, listed)
    // What the API sends is what the contract (and so the desktop) reads.
    assert.ok(ConflictResolutionSchema.safeParse(body.conflicts[0]).success)
  })

  it('answers 404, not 500, for an id that is not a uuid or a repository the user cannot see', async () => {
    const { store } = fakeStore()
    const app = appFor(store)
    for (const path of [
      '/repositories/acme%2Fwidgets/conflicts',
      `/repositories/${OTHER_REPO}/conflicts`,
    ]) {
      const res = await app.request(path)
      assert.equal(res.status, 404, path)
      assert.deepEqual(await res.json(), { error: 'Repository not found' })
    }
  })

  it('records a request for a pull request and answers 202 at once', async () => {
    const { store, requests } = fakeStore()

    const res = await appFor(store).request(
      `/repositories/${REPO}/conflicts/resolve`,
      post({ prNumber: 12 }),
    )

    assert.equal(res.status, 202)
    const body = (await res.json()) as ConflictResolution
    assert.equal(body.status, 'requested')
    assert.equal(body.prNumber, 12)
    assert.deepEqual(requests, [{ repositoryId: REPO, userId: USER, target: { prNumber: 12 } }])
  })

  it('records a request for two branches with no pull request between them', async () => {
    const { store, requests } = fakeStore()

    const res = await appFor(store).request(
      `/repositories/${REPO}/conflicts/resolve`,
      post({ sourceBranch: 'feature/login', targetBranch: 'main' }),
    )

    assert.equal(res.status, 202)
    assert.deepEqual(requests[0]?.target, { sourceBranch: 'feature/login', targetBranch: 'main' })
  })

  it('hands back the request still waiting for the same target instead of a second one', async () => {
    const pending = resolution()
    const { store, requests } = fakeStore({ pending })

    const res = await appFor(store).request(
      `/repositories/${REPO}/conflicts/resolve`,
      post({ prNumber: 12 }),
    )

    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), pending)
    assert.equal(requests.length, 0)
  })

  it('refuses a body that names no target, both, or one the worker could not pass to git', async () => {
    const { store, requests } = fakeStore()
    const app = appFor(store)
    for (const body of [
      {},
      { prNumber: 0 },
      { prNumber: '12' },
      { prNumber: 12, sourceBranch: 'a', targetBranch: 'b' },
      { sourceBranch: 'main', targetBranch: 'main' },
      { sourceBranch: '--upload-pack=x', targetBranch: 'main' },
      { sourceBranch: 'feature..main', targetBranch: 'main' },
      { sourceBranch: 'adamant/123', targetBranch: 'main' },
      { sourceBranch: 'feature' },
    ]) {
      const res = await app.request(`/repositories/${REPO}/conflicts/resolve`, post(body))
      assert.equal(res.status, 400, JSON.stringify(body))
    }
    assert.equal(requests.length, 0)
  })

  it("does not record a request on another user's repository", async () => {
    const { store, requests } = fakeStore()

    const res = await appFor(store).request(
      `/repositories/${OTHER_REPO}/conflicts/resolve`,
      post({ prNumber: 12 }),
    )

    assert.equal(res.status, 404)
    assert.equal(requests.length, 0)
  })

  it('applies the resolve rate limit before anything is recorded', async () => {
    const { store, requests } = fakeStore()
    const limited: MiddlewareHandler = async (c) => c.json({ error: 'slow down' }, 429)

    const res = await appFor(store, limited).request(
      `/repositories/${REPO}/conflicts/resolve`,
      post({ prNumber: 12 }),
    )

    assert.equal(res.status, 429)
    assert.equal(requests.length, 0)
  })

  it('reads and switches automatic resolution for the repository', async () => {
    const { store, saved } = fakeStore()
    const app = appFor(store)

    const before = await app.request(`/repositories/${REPO}/conflicts/settings`)
    assert.deepEqual(await before.json(), { autoResolve: true, canManage: true })

    const put = await app.request(`/repositories/${REPO}/conflicts/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoResolve: false }),
    })
    assert.equal(put.status, 200)
    assert.deepEqual(await put.json(), { autoResolve: false, canManage: true })
    assert.deepEqual(saved, [{ autoResolve: false }])

    const bad = await app.request(`/repositories/${REPO}/conflicts/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoResolve: 'no' }),
    })
    assert.equal(bad.status, 400)
  })

  it('without a database lists nothing and refuses to start one', async () => {
    const app = appFor(undefined)
    const list = await app.request(`/repositories/${REPO}/conflicts`)
    assert.deepEqual(await list.json(), { conflicts: [] })
    const res = await app.request(`/repositories/${REPO}/conflicts/resolve`, post({ prNumber: 1 }))
    assert.equal(res.status, 503)
  })
})

describe('merge-conflict contract', () => {
  it('takes ordinary branch names and refuses ones git would read as something else', () => {
    for (const name of ['main', 'feature/login', 'release-1.2', 'user_x/fix.thing']) {
      assert.ok(BranchNameSchema.safeParse(name).success, name)
    }
    for (const name of [
      '',
      '-x',
      '/x',
      'x/',
      'a..b',
      'a//b',
      'x.lock',
      'x.',
      'a b',
      'a~1',
      'adamant/1',
    ]) {
      assert.ok(!BranchNameSchema.safeParse(name).success, name)
    }
  })

  it('takes exactly one target', () => {
    assert.ok(ResolveConflictRequestSchema.safeParse({ prNumber: 3 }).success)
    assert.ok(
      ResolveConflictRequestSchema.safeParse({ sourceBranch: 'a', targetBranch: 'b' }).success,
    )
    assert.ok(!ResolveConflictRequestSchema.safeParse({ prNumber: 3, sourceBranch: 'a' }).success)
  })
})
