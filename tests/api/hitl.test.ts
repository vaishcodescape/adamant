import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Hono } from 'hono'
import { type HitlDecisionBody, type HitlDecisionResponse } from '@adamant/contract'
import {
  RunDecisionForbiddenError,
  RunNotAwaitingHitlError,
  RunNotFoundError,
  type RunApiStore,
} from '../../server/api/services/runStore.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import { type MiddlewareHandler } from 'hono'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const RUN_ID = '00000000-0000-0000-0000-000000000001'
const USER_ID = 'user-abc'
const DECISION_ID = '00000000-0000-0000-0000-000000000099'

/** Minimal auth middleware that injects a fixed userId. */
function fakeAuth(userId = USER_ID): MiddlewareHandler {
  return async (c, next) => {
    c.set('userId', userId)
    c.set('sessionId', 'session-1')
    await next()
  }
}

/** Returns a stub RunApiStore whose hitlDecision is controlled by the caller. */
function makeStore(
  hitlDecision: (
    userId: string,
    runId: string,
    body: HitlDecisionBody,
  ) => Promise<HitlDecisionResponse>,
): RunApiStore {
  return {
    async create() {
      throw new Error('not needed')
    },
    async list() {
      return []
    },
    async detail() {
      return null
    },
    async stop() {
      return null
    },
    async resume() {
      return null
    },
    async publishLocal() {
      return null
    },
    async ingestEvents() {
      return null
    },
    hitlDecision,
  }
}

/** POST /runs/:id/hitl with a JSON body. */
async function post(
  app: Hono,
  runId: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.request(`/runs/${runId}/hitl`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

/** Builds the full Hono app with the runs route mounted at /runs. */
function buildApp(store: RunApiStore, auth = fakeAuth()): Hono {
  const app = new Hono()
  app.route('/runs', createRunsRoute(store, auth))
  return app
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('POST /runs/:id/hitl', () => {
  // 1. Unauthenticated → 401
  it('returns 401 when no session is provided', async () => {
    const noAuth: MiddlewareHandler = async (c) => {
      return c.json({ error: 'Unauthorized' }, 401)
    }
    const store = makeStore(async () => ({
      decisionId: DECISION_ID,
      action: 'approve',
      runId: RUN_ID,
    }))
    const app = buildApp(store, noAuth)
    const res = await post(app, RUN_ID, { action: 'approve' })
    assert.equal(res.status, 401)
  })

  // 2. approve on awaiting_hitl run → 200 with decisionId
  it('returns 200 and decisionId for a valid approve', async () => {
    const store = makeStore(async (userId, runId, body) => {
      assert.equal(userId, USER_ID)
      assert.equal(runId, RUN_ID)
      assert.equal(body.action, 'approve')
      return { decisionId: DECISION_ID, action: 'approve', runId }
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'approve' })
    assert.equal(res.status, 200)
    const json = (await res.json()) as HitlDecisionResponse
    assert.equal(json.decisionId, DECISION_ID)
    assert.equal(json.action, 'approve')
    assert.equal(json.runId, RUN_ID)
  })

  // 3. approve on run not visible to user → 404
  it('returns 403 when the user may not decide the run', async () => {
    const store = makeStore(async () => {
      throw new RunDecisionForbiddenError()
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'approve' })
    assert.equal(res.status, 403)
  })

  it('returns 404 when the run is not visible to the user', async () => {
    const store = makeStore(async () => {
      throw new RunNotFoundError()
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'approve' })
    assert.equal(res.status, 404)
    const json = (await res.json()) as { error: string }
    assert.equal(json.error, 'Run not found')
  })

  // 4. approve on succeeded run → 409 with status field
  it('returns 409 with status when the run is not awaiting_hitl', async () => {
    const store = makeStore(async () => {
      throw new RunNotAwaitingHitlError('succeeded')
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'approve' })
    assert.equal(res.status, 409)
    const json = (await res.json()) as { error: string; status: string }
    assert.ok(json.error.length > 0)
    assert.equal(json.status, 'succeeded')
  })

  // 5. approve on publishing run → 409 (merge in progress)
  it('returns 409 when run is publishing (merge in progress)', async () => {
    const store = makeStore(async () => {
      throw new RunNotAwaitingHitlError('publishing')
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'approve' })
    assert.equal(res.status, 409)
    const json = (await res.json()) as { status: string }
    assert.equal(json.status, 'publishing')
  })

  // 6. request_changes on awaiting_hitl → 200, run stays awaiting_hitl
  it('returns 200 for request_changes', async () => {
    let called = false
    const store = makeStore(async (_u, _r, body) => {
      called = true
      assert.equal(body.action, 'request_changes')
      return { decisionId: DECISION_ID, action: 'request_changes', runId: RUN_ID }
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'request_changes', reason: 'needs work' })
    assert.equal(res.status, 200)
    assert.ok(called, 'hitlDecision should have been called')
    const json = (await res.json()) as HitlDecisionResponse
    assert.equal(json.action, 'request_changes')
  })

  // 7. request_changes stores reason (store receives it)
  it('passes reason to hitlDecision for request_changes', async () => {
    const reasons: (string | undefined)[] = []
    const store = makeStore(async (_u, _r, body) => {
      reasons.push(body.reason)
      return { decisionId: DECISION_ID, action: 'request_changes', runId: RUN_ID }
    })
    const app = buildApp(store)
    await post(app, RUN_ID, { action: 'request_changes', reason: 'please fix the types' })
    assert.equal(reasons[0], 'please fix the types')
  })

  // 8. abort on awaiting_hitl → 200
  it('returns 200 for abort', async () => {
    const store = makeStore(async (_u, _r, body) => {
      assert.equal(body.action, 'abort')
      return { decisionId: DECISION_ID, action: 'abort', runId: RUN_ID }
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'abort' })
    assert.equal(res.status, 200)
    const json = (await res.json()) as HitlDecisionResponse
    assert.equal(json.action, 'abort')
  })

  // 9. abort when no active approval → 200 (store handles gracefully)
  it('returns 200 for abort even when no active approval exists', async () => {
    // The store handles missing approvals gracefully by updating 0 rows — no error.
    const store = makeStore(async () => ({
      decisionId: DECISION_ID,
      action: 'abort',
      runId: RUN_ID,
    }))
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'abort' })
    assert.equal(res.status, 200)
  })

  // 10. Invalid action → 400
  it('returns 400 for an unknown action', async () => {
    const store = makeStore(async () => {
      throw new Error('should not reach store')
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'reject' })
    assert.equal(res.status, 400)
  })

  // 11. Missing action → 400
  it('returns 400 when action is missing', async () => {
    const store = makeStore(async () => {
      throw new Error('should not reach store')
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, {})
    assert.equal(res.status, 400)
  })

  // 12. reason > 2000 chars → 400
  it('returns 400 when reason exceeds 2000 characters', async () => {
    const store = makeStore(async () => {
      throw new Error('should not reach store')
    })
    const app = buildApp(store)
    const res = await post(app, RUN_ID, { action: 'request_changes', reason: 'x'.repeat(2001) })
    assert.equal(res.status, 400)
  })

  // 13. approve after prior request_changes (run still eligible) → 200
  it('returns 200 for approve after a prior request_changes', async () => {
    // The store re-activates the approval — the route layer does not care about history.
    const store = makeStore(async (_u, _r, body) => ({
      decisionId: DECISION_ID,
      action: body.action,
      runId: RUN_ID,
    }))
    const app = buildApp(store)
    await post(app, RUN_ID, { action: 'request_changes' })
    const res = await post(app, RUN_ID, { action: 'approve' })
    assert.equal(res.status, 200)
    const json = (await res.json()) as HitlDecisionResponse
    assert.equal(json.action, 'approve')
  })

  // 14. Approval + job enqueue atomicity — both happen or neither (store contract)
  it('calls hitlDecision exactly once per request', async () => {
    let calls = 0
    const store = makeStore(async () => {
      calls += 1
      return { decisionId: DECISION_ID, action: 'approve', runId: RUN_ID }
    })
    const app = buildApp(store)
    await post(app, RUN_ID, { action: 'approve' })
    // The route must call the store once; enqueue atomicity is an internal
    // concern of createPostgresRunApiStore, not tested here.
    assert.equal(calls, 1)
  })

  // 15. abort after approve (run still awaiting_hitl) → 200
  it('returns 200 for abort after approve when run is still awaiting_hitl', async () => {
    // Both decisions go through the same route handler; the store decides the final state.
    const actions: string[] = []
    const store = makeStore(async (_u, _r, body) => {
      actions.push(body.action)
      return { decisionId: DECISION_ID, action: body.action, runId: RUN_ID }
    })
    const app = buildApp(store)
    await post(app, RUN_ID, { action: 'approve' })
    const res = await post(app, RUN_ID, { action: 'abort' })
    assert.equal(res.status, 200)
    assert.deepEqual(actions, ['approve', 'abort'])
  })
})
