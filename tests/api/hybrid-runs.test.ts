/**
 * Milestone 1 — Hybrid Healing API Foundation
 *
 * Tests for:
 *   - Local-execution run creation (no Graphile Worker job enqueued)
 *   - Worker-execution run creation (existing behaviour preserved)
 *   - POST /runs/:id/publish — patch submission from local runner
 *   - POST /runs/:id/events  — audit event ingestion from local runner
 *
 * All tests use createMemoryRunApiStore (no DB) and the Hono route under
 * createAuthMiddleware, matching the patterns in routes.test.ts and run-store.test.ts.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { type RunSummary } from '@adamant/contract'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import {
  createMemoryRunApiStore,
  IngestEventsError,
  PublishLocalRunError,
} from '../../server/api/services/runStore.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const session = 'cli-session'
const userId = '00000000-0000-0000-0000-000000000001'

function routeFor(store: ReturnType<typeof createMemoryRunApiStore>) {
  return createRunsRoute(
    store,
    createAuthMiddleware({
      authenticate: async (token) =>
        token === session ? { sessionId: 'session-1', userId } : null,
    }),
  )
}

const headers = {
  ADAMANT_SESSION: session,
  'content-type': 'application/json',
}

function sha256hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Create a valid unified diff string of `size` bytes (approximately). */
function makePatch(size: number): string {
  const header = 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,1 +1,1 @@\n-old\n'
  const fill = '+' + 'x'.repeat(97) + '\n' // 100 bytes per line
  const lines = Math.max(0, Math.ceil((size - header.length) / 100))
  return header + fill.repeat(lines)
}

// ---------------------------------------------------------------------------
// Run creation — execution field
// ---------------------------------------------------------------------------

describe('hybrid run creation', () => {
  it('defaults to worker execution when execution is omitted', async () => {
    const store = createMemoryRunApiStore()
    const route = routeFor(store)

    const response = await route.request('/', {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'k1' },
      body: JSON.stringify({ repositoryId: 'repo-1', sourceSha: 'a'.repeat(40) }),
    })
    assert.equal(response.status, 202)
    const body = (await response.json()) as { run: RunSummary }
    // Execution 'worker' is the default; it may be absent (optional field) or 'worker'.
    assert.ok(
      body.run.execution === undefined || body.run.execution === 'worker',
      `Expected execution to be 'worker' or absent, got ${body.run.execution}`,
    )
  })

  it("accepts execution: 'worker' explicitly and returns the run", async () => {
    const store = createMemoryRunApiStore()
    const route = routeFor(store)

    const response = await route.request('/', {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'k1' },
      body: JSON.stringify({
        repositoryId: 'repo-1',
        sourceSha: 'a'.repeat(40),
        execution: 'worker',
      }),
    })
    assert.equal(response.status, 202)
    const body = (await response.json()) as { run: RunSummary }
    assert.ok(
      body.run.execution === undefined || body.run.execution === 'worker',
      `Expected 'worker' or absent, got ${body.run.execution}`,
    )
  })

  it("accepts execution: 'local' and stores the run with execution='local'", async () => {
    const store = createMemoryRunApiStore()
    const route = routeFor(store)

    const response = await route.request('/', {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'k1' },
      body: JSON.stringify({
        repositoryId: 'repo-1',
        sourceSha: 'a'.repeat(40),
        execution: 'local',
      }),
    })
    assert.equal(response.status, 202)
    const body = (await response.json()) as { run: RunSummary }
    assert.equal(body.run.execution, 'local')
    assert.equal(body.run.status, 'queued')
  })

  it('rejects an invalid execution value', async () => {
    const store = createMemoryRunApiStore()
    const route = routeFor(store)

    const response = await route.request('/', {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'k1' },
      body: JSON.stringify({
        repositoryId: 'repo-1',
        sourceSha: 'a'.repeat(40),
        execution: 'remote',
      }),
    })
    assert.equal(response.status, 400)
  })

  it('stores the execution field in the run.queued audit event payload', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create({
      repositoryId: 'r1',
      sourceSha: 'abc',
      idempotencyKey: 'k',
      userId,
      execution: 'local',
    })
    const detail = await store.detail(userId, run.id)
    assert.ok(detail !== null)
    const queued = detail.auditEvents.find((e) => e.eventType === 'run.queued')
    assert.ok(queued !== undefined)
    assert.equal(queued.payload['execution'], 'local')
  })

  it('idempotent replay works for local runs', async () => {
    const store = createMemoryRunApiStore()
    const first = await store.create({
      repositoryId: 'r1',
      sourceSha: 'abc',
      idempotencyKey: 'same-key',
      userId,
      execution: 'local',
    })
    const second = await store.create({
      repositoryId: 'r1',
      sourceSha: 'abc',
      idempotencyKey: 'same-key',
      userId,
      execution: 'local',
    })
    assert.equal(second.created, false)
    assert.equal(second.run.id, first.run.id)
  })
})

// ---------------------------------------------------------------------------
// store.publishLocal — unit-level
// ---------------------------------------------------------------------------

describe('store.publishLocal', () => {
  async function setupLocal() {
    const store = createMemoryRunApiStore()
    const { run } = await store.create({
      repositoryId: 'r1',
      sourceSha: 'abc',
      idempotencyKey: 'k',
      userId,
      execution: 'local',
    })
    return { store, runId: run.id }
  }

  it('returns null for a run owned by a different user', async () => {
    const { store, runId } = await setupLocal()
    const patch = makePatch(100)
    const result = await store.publishLocal('other-user', runId, {
      patch,
      candidateHash: sha256hex(patch),
    })
    assert.equal(result, null)
  })

  it('returns null for an unknown run id', async () => {
    const store = createMemoryRunApiStore()
    const patch = makePatch(100)
    const result = await store.publishLocal(userId, 'no-such-run', {
      patch,
      candidateHash: sha256hex(patch),
    })
    assert.equal(result, null)
  })

  it('transitions the run to awaiting_hitl and records the patch', async () => {
    const { store, runId } = await setupLocal()
    const patch = makePatch(500)
    const result = await store.publishLocal(userId, runId, {
      patch,
      candidateHash: sha256hex(patch),
    })
    assert.ok(result !== null)
    assert.equal(result.run.status, 'awaiting_hitl')

    const detail = await store.detail(userId, runId)
    assert.ok(detail !== null)
    assert.equal(detail.latestPatch?.diff.length ?? 0, patch.length)
    const auditEntry = detail.auditEvents.find((e) => e.eventType === 'run.local_patch_submitted')
    assert.ok(auditEntry !== undefined)
    assert.equal(auditEntry.payload['candidateHash'], sha256hex(patch))
  })

  it('rejects a worker run attempting to publish via the local endpoint', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create({
      repositoryId: 'r1',
      sourceSha: 'abc',
      idempotencyKey: 'k',
      userId,
      execution: 'worker',
    })
    const patch = makePatch(100)
    await assert.rejects(
      () => store.publishLocal(userId, run.id, { patch, candidateHash: sha256hex(patch) }),
      (error) => {
        assert.ok(error instanceof PublishLocalRunError)
        assert.equal(error.reason, 'not_local_run')
        return true
      },
    )
  })

  it('rejects a candidateHash that does not match the patch', async () => {
    const { store, runId } = await setupLocal()
    await assert.rejects(
      () =>
        store.publishLocal(userId, runId, {
          patch: makePatch(100),
          candidateHash: 'a'.repeat(64), // wrong hash
        }),
      (error) => {
        assert.ok(error instanceof PublishLocalRunError)
        assert.equal(error.reason, 'hash_mismatch')
        return true
      },
    )
  })

  it('rejects a second publication on the same run (already_published)', async () => {
    const { store, runId } = await setupLocal()
    const patch = makePatch(100)
    await store.publishLocal(userId, runId, { patch, candidateHash: sha256hex(patch) })

    // Reset status to allow the check to reach already_published (not run_not_active).
    // The store's internal run is now 'awaiting_hitl', so we expect run_not_active or
    // already_published depending on which guard fires first.
    await assert.rejects(
      () => store.publishLocal(userId, runId, { patch, candidateHash: sha256hex(patch) }),
      (error) => {
        assert.ok(error instanceof PublishLocalRunError)
        assert.ok(
          error.reason === 'run_not_active' || error.reason === 'already_published',
          `Expected run_not_active or already_published, got ${error.reason}`,
        )
        return true
      },
    )
  })

  it('includes diagnosis and plan in the audit event when provided', async () => {
    const { store, runId } = await setupLocal()
    const patch = makePatch(100)
    await store.publishLocal(userId, runId, {
      patch,
      candidateHash: sha256hex(patch),
      diagnosis: 'null pointer dereference at line 42',
      plan: 'add null guard before access',
    })
    const detail = await store.detail(userId, runId)
    const auditEntry = detail?.auditEvents.find((e) => e.eventType === 'run.local_patch_submitted')
    assert.equal(auditEntry?.payload['diagnosis'], 'null pointer dereference at line 42')
    assert.equal(auditEntry?.payload['plan'], 'add null guard before access')
  })
})

// ---------------------------------------------------------------------------
// POST /runs/:id/publish — route-level
// ---------------------------------------------------------------------------

describe('POST /runs/:id/publish via route', () => {
  async function setupLocalRun() {
    const store = createMemoryRunApiStore()
    const { run } = await store.create({
      repositoryId: 'r1',
      sourceSha: 'a'.repeat(40),
      idempotencyKey: 'k',
      userId,
      execution: 'local',
    })
    const route = routeFor(store)
    return { store, runId: run.id, route }
  }

  it('returns 401 without a session', async () => {
    const { runId } = await setupLocalRun()
    const store = createMemoryRunApiStore()
    const route = routeFor(store)
    const patch = makePatch(100)
    const response = await route.request(`/${runId}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ patch, candidateHash: sha256hex(patch) }),
    })
    assert.equal(response.status, 401)
  })

  it('returns 404 for an unknown run id', async () => {
    const { route } = await setupLocalRun()
    const patch = makePatch(100)
    const response = await route.request('/no-such-run/publish', {
      method: 'POST',
      headers,
      body: JSON.stringify({ patch, candidateHash: sha256hex(patch) }),
    })
    assert.equal(response.status, 404)
  })

  it('returns 400 for a missing patch', async () => {
    const { runId, route } = await setupLocalRun()
    const response = await route.request(`/${runId}/publish`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ candidateHash: 'a'.repeat(64) }),
    })
    assert.equal(response.status, 400)
  })

  it('returns 400 for a candidateHash that does not match', async () => {
    const { runId, route } = await setupLocalRun()
    const patch = makePatch(100)
    const response = await route.request(`/${runId}/publish`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ patch, candidateHash: 'b'.repeat(64) }),
    })
    assert.equal(response.status, 400)
    const body = (await response.json()) as { reason: string }
    assert.equal(body.reason, 'hash_mismatch')
  })

  it('returns 400 for a worker run trying to use the publish endpoint', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create({
      repositoryId: 'r1',
      sourceSha: 'a'.repeat(40),
      idempotencyKey: 'kw',
      userId,
      execution: 'worker',
    })
    const route = routeFor(store)
    const patch = makePatch(100)
    const response = await route.request(`/${run.id}/publish`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ patch, candidateHash: sha256hex(patch) }),
    })
    assert.equal(response.status, 400)
    const body = (await response.json()) as { reason: string }
    assert.equal(body.reason, 'not_local_run')
  })

  it('returns 200 and awaiting_hitl status on a valid publish', async () => {
    const { runId, route } = await setupLocalRun()
    const patch = makePatch(500)
    const response = await route.request(`/${runId}/publish`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ patch, candidateHash: sha256hex(patch) }),
    })
    assert.equal(response.status, 200)
    const body = (await response.json()) as { run: RunSummary }
    assert.equal(body.run.status, 'awaiting_hitl')
  })

  it('returns 409 on a duplicate publish', async () => {
    const { runId, route } = await setupLocalRun()
    const patch = makePatch(100)
    const request = () =>
      route.request(`/${runId}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ patch, candidateHash: sha256hex(patch) }),
      })
    const first = await request()
    assert.equal(first.status, 200)
    // A retry after a lost response must be recognisable as a replay, not a permanent failure.
    const second = await request()
    assert.equal(second.status, 409)
    const body = (await second.json()) as { reason: string }
    assert.equal(body.reason, 'already_published')
  })

  it('accepts a patch whose JSON encoding is far larger than its character count', async () => {
    const { runId, route } = await setupLocalRun()
    // Every quote is escaped as two bytes, so this body is ~400 KB for ~200k characters.
    const patch = 'diff --git a/x b/x\n+' + '"'.repeat(199_000)
    const response = await route.request(`/${runId}/publish`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ patch, candidateHash: sha256hex(patch) }),
    })
    assert.equal(response.status, 200)
  })
})

// ---------------------------------------------------------------------------
// store.ingestEvents — unit-level
// ---------------------------------------------------------------------------

describe('store.ingestEvents', () => {
  async function setupRun(execution: 'local' | 'worker' = 'local') {
    const store = createMemoryRunApiStore()
    const { run } = await store.create({
      repositoryId: 'r1',
      sourceSha: 'abc',
      idempotencyKey: 'k',
      userId,
      execution,
    })
    return { store, runId: run.id }
  }

  it('returns null for an unknown run', async () => {
    const store = createMemoryRunApiStore()
    const result = await store.ingestEvents(userId, 'no-such-run', [])
    assert.equal(result, null)
  })

  it('returns null for a run owned by a different user', async () => {
    const { store, runId } = await setupRun()
    const result = await store.ingestEvents('other', runId, [
      { eventType: 'run.step', payload: {} },
    ])
    assert.equal(result, null)
  })

  it('returns { ingested: 0 } for an empty batch', async () => {
    const { store, runId } = await setupRun()
    const result = await store.ingestEvents(userId, runId, [])
    assert.deepEqual(result, { ingested: 0 })
  })

  it('appends events to the audit trail and returns ingested count', async () => {
    const { store, runId } = await setupRun()
    const result = await store.ingestEvents(userId, runId, [
      { eventType: 'run.step', payload: { node: 'repair' } },
      { eventType: 'run.tool_call', payload: { tool: 'readFile' } },
    ])
    assert.deepEqual(result, { ingested: 2 })

    const detail = await store.detail(userId, runId)
    assert.ok(detail !== null)
    const stepEvent = detail.auditEvents.find((e) => e.eventType === 'run.step')
    assert.ok(stepEvent !== undefined)
    assert.equal(stepEvent.payload['node'], 'repair')
  })

  it('rejects run.sandboxed (privileged event type)', async () => {
    const { store, runId } = await setupRun()
    await assert.rejects(
      () =>
        store.ingestEvents(userId, runId, [
          { eventType: 'run.sandboxed', payload: { verdict: 'pass' } },
        ]),
      (error) => {
        assert.ok(error instanceof IngestEventsError)
        assert.equal(error.reason, 'privileged_event')
        return true
      },
    )
  })

  it('rejects run.merged (privileged event type)', async () => {
    const { store, runId } = await setupRun()
    await assert.rejects(
      () => store.ingestEvents(userId, runId, [{ eventType: 'run.merged', payload: {} }]),
      (error) => {
        assert.ok(error instanceof IngestEventsError)
        assert.equal(error.reason, 'privileged_event')
        return true
      },
    )
  })

  it('rejects run.pr_opened (privileged event type)', async () => {
    const { store, runId } = await setupRun()
    await assert.rejects(
      () => store.ingestEvents(userId, runId, [{ eventType: 'run.pr_opened', payload: {} }]),
      (error) => {
        assert.ok(error instanceof IngestEventsError)
        assert.equal(error.reason, 'privileged_event')
        return true
      },
    )
  })

  it('rejects server-authored events that drive merge and deploy matching', async () => {
    const { store, runId } = await setupRun()
    for (const eventType of [
      'run.succeeded',
      'run.retrieved',
      'run.deploy_failed',
      'run.hitl_approved',
      'run.local_patch_submitted',
    ]) {
      await assert.rejects(
        () => store.ingestEvents(userId, runId, [{ eventType, payload: {} }]),
        (error) => {
          assert.ok(error instanceof IngestEventsError)
          assert.equal(error.reason, 'privileged_event')
          return true
        },
        eventType,
      )
    }
  })

  it('rejects events for a worker-execution run', async () => {
    const { store, runId } = await setupRun('worker')
    await assert.rejects(
      () => store.ingestEvents(userId, runId, [{ eventType: 'run.step', payload: {} }]),
      (error) => {
        assert.ok(error instanceof IngestEventsError)
        assert.equal(error.reason, 'not_local_run')
        return true
      },
    )
    const detail = await store.detail(userId, runId)
    assert.equal(
      detail?.auditEvents.find((e) => e.eventType === 'run.step'),
      undefined,
    )
  })

  it('rejects a batch if any event is privileged, even if others are safe', async () => {
    const { store, runId } = await setupRun()
    await assert.rejects(
      () =>
        store.ingestEvents(userId, runId, [
          { eventType: 'run.step', payload: {} },
          { eventType: 'run.merged', payload: {} },
        ]),
      (error) => {
        assert.ok(error instanceof IngestEventsError)
        return true
      },
    )
    // Verify no events were written (the rejection is pre-insert).
    const detail = await store.detail(userId, runId)
    const stepEvent = detail?.auditEvents.find((e) => e.eventType === 'run.step')
    assert.equal(stepEvent, undefined)
  })
})

// ---------------------------------------------------------------------------
// POST /runs/:id/events — route-level
// ---------------------------------------------------------------------------

describe('POST /runs/:id/events via route', () => {
  async function setupLocalRoute() {
    const store = createMemoryRunApiStore()
    const { run } = await store.create({
      repositoryId: 'r1',
      sourceSha: 'a'.repeat(40),
      idempotencyKey: 'k',
      userId,
      execution: 'local',
    })
    return { store, runId: run.id, route: routeFor(store) }
  }

  it('returns 401 without a session', async () => {
    const { runId } = await setupLocalRoute()
    const store = createMemoryRunApiStore()
    const route = routeFor(store)
    const response = await route.request(`/${runId}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [] }),
    })
    assert.equal(response.status, 401)
  })

  it('returns 404 for an unknown run id', async () => {
    const { route } = await setupLocalRoute()
    const response = await route.request('/no-such-run/events', {
      method: 'POST',
      headers,
      body: JSON.stringify({ events: [{ eventType: 'run.step', payload: {} }] }),
    })
    assert.equal(response.status, 404)
  })

  it('returns 400 for an invalid events payload', async () => {
    const { runId, route } = await setupLocalRoute()
    const response = await route.request(`/${runId}/events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ events: 'not-an-array' }),
    })
    assert.equal(response.status, 400)
  })

  it('returns 403 when a privileged event type is submitted', async () => {
    const { runId, route } = await setupLocalRoute()
    const response = await route.request(`/${runId}/events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        events: [{ eventType: 'run.sandboxed', payload: { verdict: 'pass' } }],
      }),
    })
    assert.equal(response.status, 403)
    const body = (await response.json()) as { reason: string }
    assert.equal(body.reason, 'privileged_event')
  })

  it('ingests valid events and returns { ingested: N }', async () => {
    const { runId, route } = await setupLocalRoute()
    const response = await route.request(`/${runId}/events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        events: [
          { eventType: 'run.step', payload: { node: 'repair' } },
          { eventType: 'run.tool_call', payload: { tool: 'writeFile' } },
        ],
      }),
    })
    assert.equal(response.status, 200)
    const body = (await response.json()) as { ingested: number }
    assert.equal(body.ingested, 2)
  })
})

describe('local run kind updates for a deploy classification', () => {
  it('promotes a local ci heal to cd and leaves a worker heal as ci', async () => {
    const store = createMemoryRunApiStore()
    const route = routeFor(store)
    const created = await route.request('/', {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'cd-local' },
      body: JSON.stringify({
        repositoryId: 'repo-1',
        sourceSha: 'a'.repeat(40),
        execution: 'local',
      }),
    })
    assert.equal(created.status, 202)
    const { run } = (await created.json()) as { run: RunSummary }
    assert.equal(run.kind, 'ci')

    const updated = await route.request(`/${run.id}/kind`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'cd' }),
    })
    assert.equal(updated.status, 200)
    const classified = (await updated.json()) as RunSummary
    assert.equal(classified.kind, 'cd')

    const again = await route.request(`/${run.id}/kind`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'cd' }),
    })
    assert.equal(again.status, 200)
    assert.equal(((await again.json()) as RunSummary).kind, 'cd')

    const worker = await route.request('/', {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': 'cd-worker' },
      body: JSON.stringify({
        repositoryId: 'repo-1',
        sourceSha: 'b'.repeat(40),
        execution: 'worker',
      }),
    })
    assert.equal(worker.status, 202)
    const workerRun = ((await worker.json()) as { run: RunSummary }).run
    const refused = await route.request(`/${workerRun.id}/kind`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'cd' }),
    })
    assert.equal(refused.status, 404)
    const detail = await store.detail(userId, workerRun.id)
    assert.equal(detail?.run.kind, 'ci')
  })

  it('does not reclassify a local conflict repair as a deploy', async () => {
    const store = createMemoryRunApiStore()
    const created = await store.create({
      repositoryId: 'repo-1',
      sourceSha: 'c'.repeat(40),
      idempotencyKey: 'conflict:1',
      userId,
      execution: 'local',
    })
    assert.equal(created.run.kind, 'conflict')
    assert.equal(await store.setLocalRunKind?.(userId, created.run.id), null)
    assert.equal((await store.detail(userId, created.run.id))?.run.kind, 'conflict')
  })
})
