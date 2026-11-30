import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { createActivityRoute } from '../../server/api/routes/activity.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import { createActivityService } from '../../server/api/services/activityService.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { extractRunReasons } from '../../server/api/services/run-telemetry.ts'
import { Hono } from 'hono'

const REPO_A = '11111111-1111-4111-8111-111111111111'
const REPO_B = '22222222-2222-4222-8222-222222222222'
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

function buildApp(store: ReturnType<typeof createMemoryRunApiStore>, userId = 'user-1') {
  return createRunsRoute(
    store,
    createAuthMiddleware({
      authenticate: async (token) => {
        if (token === 'valid-1') return { sessionId: 'sess-1', userId }
        if (token === 'valid-2') return { sessionId: 'sess-2', userId: 'user-2' }
        return null
      },
    }),
  )
}

function authHeader(token = 'valid-1') {
  return { Authorization: `Bearer ${token}` }
}

describe('US-10 run supervision API & store', () => {
  it('filters by status, repositoryId, search query q, time bounds, and paginates accurately', async () => {
    const store = createMemoryRunApiStore()
    const r1 = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'k-1',
      userId: 'user-1',
    })
    const r2 = await store.create({
      repositoryId: REPO_B,
      sourceSha: SHA_B,
      idempotencyKey: 'k-2',
      userId: 'user-1',
    })
    const r3 = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_B,
      idempotencyKey: 'k-3',
      userId: 'user-1',
    })
    await store.stop('user-1', r2.run.id, { reason: 'No longer needed' })
    await store.escalate?.('user-1', r3.run.id, { reason: 'Needs maintainer review' })

    const app = buildApp(store)

    // Without query params: preserves exact legacy `{ runs }` shape
    const plainRes = await app.request('/', { headers: authHeader() })
    assert.equal(plainRes.status, 200)
    const plainBody = (await plainRes.json()) as Record<string, unknown>
    assert.deepEqual(Object.keys(plainBody), ['runs'])
    assert.equal((plainBody.runs as unknown[]).length, 3)

    // Filter by status
    const hitlRes = await app.request('/?status=awaiting_hitl', { headers: authHeader() })
    assert.equal(hitlRes.status, 200)
    const hitlBody = (await hitlRes.json()) as {
      runs: { id: string }[]
      total: number
      hasMore: boolean
    }
    assert.equal(hitlBody.total, 1)
    assert.equal(hitlBody.runs[0]?.id, r3.run.id)
    assert.equal(hitlBody.hasMore, false)

    // Filter by repositoryId + q (prefix of run id)
    const qRes = await app.request(
      `/?repositoryId=${REPO_A}&q=${encodeURIComponent(r1.run.id.slice(0, 8))}`,
      { headers: authHeader() },
    )
    assert.equal(qRes.status, 200)
    const qBody = (await qRes.json()) as { runs: { id: string }[]; total: number }
    assert.equal(qBody.total, 1)
    assert.equal(qBody.runs[0]?.id, r1.run.id)

    // Pagination limit=2, offset=0 then offset=2
    const page1 = await app.request('/?limit=2&offset=0', { headers: authHeader() })
    const p1 = (await page1.json()) as {
      runs: unknown[]
      total: number
      hasMore: boolean
      limit: number
      offset: number
    }
    assert.equal(p1.total, 3)
    assert.equal(p1.runs.length, 2)
    assert.equal(p1.hasMore, true)

    const page2 = await app.request('/?limit=2&offset=2', { headers: authHeader() })
    const p2 = (await page2.json()) as { runs: unknown[]; total: number; hasMore: boolean }
    assert.equal(p2.total, 3)
    assert.equal(p2.runs.length, 1)
    assert.equal(p2.hasMore, false)

    // Invalid query parameters rejected cleanly with 400
    assert.equal((await app.request('/?status=bogus', { headers: authHeader() })).status, 400)
    assert.equal((await app.request('/?limit=999', { headers: authHeader() })).status, 400)
  })

  it('aggregates triage, worker lease, sandbox commands, patch failures, redacts secrets, and reports Unavailable cost honestly', async () => {
    const store = createMemoryRunApiStore()
    const created = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'detail-1',
      userId: 'user-1',
    })
    const runId = created.run.id

    store.workerLease?.(runId, {
      leaseOwner: 'worker-west-1',
      leaseGeneration: 2,
      leasedUntil: new Date(Date.now() + 60_000),
      heartbeatAt: new Date(),
      recoveryCount: 1,
      hasUntestedCandidate: true,
    })
    store.triageResult?.(runId, {
      category: 'repairable',
      reasonCode: 'unit_test_failure',
      filePath: 'src/auth.ts',
      lineNumber: 42,
      parsedError: 'Expected valid Bearer ghp_1234567890abcdefghij',
      failingTests: ['auth.test.ts > verifies token'],
    })
    store.patchAttempt(runId, {
      attemptNumber: 1,
      outcome: 'failed_validation',
      candidateHash: 'sha256:bad1',
      failureReason: 'Test failed with token sk-ant-secret1234567890abcd',
      patchDiff: 'bad',
    })
    store.sandboxResult(runId, {
      attemptNumber: 1,
      verdict: 'fail',
      durationMs: 1450,
      candidateHash: 'sha256:bad1',
      baseSha: SHA_A,
      commands: ['pnpm test tests/auth.test.ts'],
      exitCode: 1,
      artifactRef: 's3://bucket/run/attempt-1.log',
    })
    store.toolInvocation?.(runId, { toolName: 'run_tests', outcome: 'error' })
    store.toolInvocation?.(runId, { toolName: 'read_file', outcome: 'ok' })

    // Record agent.run usage audit event via ingestEvents or local flow + escalation reason containing a secret
    await store.escalate?.('user-1', runId, {
      reason: 'Escalating: saw leaked Bearer tok_secret_value_12345 in fixture log',
    })

    const detail = await store.detail('user-1', runId)
    assert.ok(detail)
    assert.equal(detail.worker?.recoveryCount, 1)
    assert.equal(detail.worker?.leaseGeneration, 2)
    assert.equal(detail.worker?.hasUntestedCandidate, true)
    assert.equal(detail.worker?.state, 'unclaimed') // cleared on escalation
    assert.equal(detail.worker?.leaseOwner, null)

    assert.equal(detail.triage?.category, 'repairable')
    assert.equal(detail.triage?.filePath, 'src/auth.ts')
    assert.equal(detail.triage?.lineNumber, 42)
    assert.ok(detail.triage?.parsedError && !detail.triage.parsedError.includes('ghp_'))
    assert.ok(detail.triage?.parsedError?.includes('[redacted]'))

    assert.equal(detail.patchAttempts?.length, 1)
    assert.equal(detail.patchAttempts?.[0]?.outcome, 'failed')
    assert.ok(detail.patchAttempts?.[0]?.failureReason?.includes('[redacted]'))
    assert.ok(!detail.patchAttempts?.[0]?.failureReason?.includes('sk-ant-'))

    assert.deepEqual(detail.sandboxResults[0]?.commands, ['pnpm test tests/auth.test.ts'])
    assert.equal(detail.sandboxResults[0]?.exitCode, 1)
    assert.equal(detail.sandboxResults[0]?.artifactRef, 's3://bucket/run/attempt-1.log')

    assert.equal(detail.usage?.tools.totalCalls, 2)
    assert.equal(detail.usage?.tools.failedCalls, 1)
    assert.equal(detail.usage?.cost.status, 'unavailable')
    assert.equal(detail.usage?.cost.amountUsd, null)
    assert.match(detail.usage?.cost.methodology ?? '', /unavailable|No agent model usage/i)

    assert.ok(detail.evidenceSummary?.escalationReason?.includes('[redacted]'))
    assert.ok(!detail.evidenceSummary?.escalationReason?.includes('tok_secret_value_12345'))
    assert.deepEqual(detail.evidenceSummary?.testedChecks, ['pnpm test tests/auth.test.ts'])
    assert.ok(detail.evidenceSummary?.untestedNote)
  })

  it('enforces authentication (401), cross-user isolation (404), authorization (403), and optimistic version conflicts (409)', async () => {
    let denyControl = false
    const events: unknown[] = []
    const store = createMemoryRunApiStore({
      activity: { publish: (e) => events.push(e) },
      canView: () => true, // Simulate repository collaborator visibility in shared repo
      canControl: () => !denyControl,
    })
    const created = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'authz-1',
      userId: 'user-1',
    })
    const app = buildApp(store)
    const runId = created.run.id

    // 401 when unauthenticated
    assert.equal((await app.request('/')).status, 401)
    assert.equal((await app.request(`/${runId}`)).status, 401)
    assert.equal((await app.request(`/${runId}/stop`, { method: 'POST' })).status, 401)
    assert.equal(
      (
        await app.request(`/${runId}/escalate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'test' }),
        })
      ).status,
      401,
    )

    // 403 when visible run is controlled by unauthorized actor
    denyControl = true
    assert.equal(
      (
        await app.request(`/${runId}/stop`, {
          method: 'POST',
          headers: authHeader('valid-2'),
        })
      ).status,
      403,
    )
    assert.equal(
      (
        await app.request(`/${runId}/escalate`, {
          method: 'POST',
          headers: { ...authHeader('valid-2'), 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'not allowed' }),
        })
      ).status,
      403,
    )

    // Authorized maintainer with stale expectedVersion gets 409 Conflict
    denyControl = false
    const staleRes = await app.request(`/${runId}/escalate`, {
      method: 'POST',
      headers: { ...authHeader('valid-1'), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Need manual look', expectedVersion: 999 }),
    })
    assert.equal(staleRes.status, 409)

    // Valid escalate transitions queued -> awaiting_hitl, version 1 -> 2, logs run.escalated audit
    const okRes = await app.request(`/${runId}/escalate`, {
      method: 'POST',
      headers: { ...authHeader('valid-1'), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Need manual look', expectedVersion: 1 }),
    })
    assert.equal(okRes.status, 200)
    const okBody = (await okRes.json()) as {
      run: { status: string; version: number }
      escalated: boolean
    }
    assert.equal(okBody.escalated, true)
    assert.equal(okBody.run.status, 'awaiting_hitl')
    assert.equal(okBody.run.version, 2)

    // Second escalate with old version 1 -> 409; idempotent escalate at current version -> escalated: false
    const dupStale = await app.request(`/${runId}/escalate`, {
      method: 'POST',
      headers: { ...authHeader('valid-1'), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Retry escalate', expectedVersion: 1 }),
    })
    assert.equal(dupStale.status, 409)

    const dupCurrent = await app.request(`/${runId}/escalate`, {
      method: 'POST',
      headers: { ...authHeader('valid-1'), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Retry escalate', expectedVersion: 2 }),
    })
    assert.equal(dupCurrent.status, 200)
    assert.equal(((await dupCurrent.json()) as { escalated: boolean }).escalated, false)

    // Unknown run -> 404 on isolated store
    const isolatedStore = createMemoryRunApiStore()
    const isoApp = buildApp(isolatedStore)
    const isoRun = await isolatedStore.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'iso-1',
      userId: 'user-1',
    })
    assert.equal(
      (await isoApp.request(`/${isoRun.run.id}`, { headers: authHeader('valid-2') })).status,
      404,
    )
    assert.equal(
      (
        await isoApp.request(`/${isoRun.run.id}/escalate`, {
          method: 'POST',
          headers: { ...authHeader('valid-2'), 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'Cross user check' }),
        })
      ).status,
      404,
    )
  })

  it('losing client/browser SSE or GET connections does not alter run state', async () => {
    const activity = createActivityService()
    const store = createMemoryRunApiStore({ activity })
    const created = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'disconnect-1',
      userId: 'user-1',
    })
    store.workerLease?.(created.run.id, {
      leaseOwner: 'worker-east-1',
      leaseGeneration: 1,
      leasedUntil: new Date(Date.now() + 60_000),
    })

    const activityRoot = new Hono()
    activityRoot.use(
      '*',
      createAuthMiddleware({
        authenticate: async (token) =>
          token === 'valid-1' ? { sessionId: 'sess-1', userId: 'user-1' } : null,
      }),
    )
    activityRoot.route('/activity', createActivityRoute(activity))

    const sseController = new AbortController()
    const sseResponse = await activityRoot.request('/activity', {
      headers: authHeader(),
      signal: sseController.signal,
    })
    assert.equal(sseResponse.status, 200)
    const reader = sseResponse.body?.getReader()
    await reader?.cancel('browser closed')
    sseController.abort()

    const app = buildApp(store)
    const getRes = await app.request(`/${created.run.id}`, { headers: authHeader() })
    assert.equal(getRes.status, 200)

    const after = await store.detail('user-1', created.run.id)
    assert.equal(after?.run.status, 'queued')
    assert.equal(after?.run.version, 1)
    assert.equal(after?.worker?.state, 'active')
    assert.equal(after?.worker?.leaseOwner, 'worker-east-1')
  })

  it('rejects escalation on terminal runs and aggregates recorded model token usage without fabricating pricing', async () => {
    const store = createMemoryRunApiStore()
    const created = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'usage-1',
      userId: 'user-1',
      execution: 'local',
    })
    const runId = created.run.id
    // Privileged worker event agent.run is rejected by local ingestEvents but aggregated when recorded by worker.
    await assert.rejects(() =>
      store.ingestEvents('user-1', runId, [{ eventType: 'agent.run', payload: {} }]),
    )
    store.auditEvent?.(runId, {
      eventType: 'agent.run',
      payload: {
        step: 'repair',
        provider: 'anthropic',
        transport: 'api',
        model: 'claude-3-7-sonnet',
        durationMs: 3200,
        requests: 2,
        usage: { input: 1500, cached: 500, output: 420, reasoning: 80 },
      },
    })
    await store.stop('user-1', runId, { reason: 'Stopped by maintainer' })

    const detail = await store.detail('user-1', runId)
    assert.ok(detail)
    assert.equal(detail.usage?.totals.requests, 2)
    assert.equal(detail.usage?.totals.inputTokens, 1500)
    assert.equal(detail.usage?.totals.cachedTokens, 500)
    assert.equal(detail.usage?.totals.outputTokens, 420)
    assert.equal(detail.usage?.totals.reasoningTokens, 80)
    assert.equal(detail.usage?.models[0]?.model, 'claude-3-7-sonnet')
    assert.equal(detail.usage?.cost.status, 'unavailable')
    assert.equal(detail.usage?.cost.amountUsd, null)
    assert.match(detail.usage?.cost.methodology ?? '', /1500 input, 420 output/)

    // Terminal aborted run refuses escalation with 409
    const app = buildApp(store)
    const escTerminal = await app.request(`/${runId}/escalate`, {
      method: 'POST',
      headers: { ...authHeader(), 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Cannot escalate stopped run' }),
    })
    assert.equal(escTerminal.status, 409)
  })

  it('aligns repository maintainer visibility with control permissions and preserves chronological pending patch attempts', async () => {
    const maintainers = new Set(['creator-1', 'installer-2'])
    const store = createMemoryRunApiStore({
      canView: (userId) => maintainers.has(userId),
      canControl: (userId) => maintainers.has(userId),
    })

    const created = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'shared-1',
      userId: 'creator-1',
    })
    store.patchAttempt(created.run.id, {
      attemptNumber: 1,
      candidateHash: 'a'.repeat(64),
      outcome: 'failed_validation',
      failureReason: 'Test failed',
      patchDiff: 'diff-1',
    })
    store.patchAttempt(created.run.id, {
      attemptNumber: 2,
      candidateHash: 'b'.repeat(64),
      outcome: 'success',
      patchDiff: 'diff-2',
    })

    // Co-installer sees same detail and patch order, and unrelated user gets null
    const installerDetail = await store.detail('installer-2', created.run.id)
    assert.ok(installerDetail)
    assert.deepEqual(
      installerDetail.patchAttempts?.map((p) => p.attemptNumber),
      [1, 2],
    )
    assert.equal(await store.detail('outsider-3', created.run.id), null)

    const stopRes = await store.stop('installer-2', created.run.id, {
      reason: 'Maintainer stopped',
    })
    assert.equal(stopRes?.stopped, true)
  })
})

describe('US-10 review follow-ups', () => {
  const event = (eventType: string, payload: Record<string, unknown> = {}, minute = 0) => ({
    id: `evt-${eventType}-${minute}`,
    runId: 'run-1',
    eventType,
    payload,
    actorUserId: null,
    createdAt: new Date(Date.UTC(2026, 10, 30, 12, minute)).toISOString(),
  })

  it('reports a maintainer HITL abort reason from the run.hitl_aborted event', () => {
    const reasons = extractRunReasons(
      [event('run.hitl_aborted', { reason: 'unsafe migration' })],
      [],
    )
    assert.equal(reasons.cancellationReason, 'unsafe migration')
    const fallback = extractRunReasons([event('run.hitl_aborted', { reason: null })], [])
    assert.equal(fallback.cancellationReason, 'Aborted by maintainer decision')
  })

  it('drops failure, cancellation, and escalation reasons recorded before a resume', () => {
    const reasons = extractRunReasons(
      [
        event('run.failed', { reason: 'sandbox fail' }, 0),
        event('run.stopped', { reason: 'paused' }, 1),
        event('run.escalated', { reason: 'needs review' }, 2),
        event('run.resumed', {}, 3),
      ],
      [],
    )
    assert.deepEqual(reasons, {
      escalationReason: null,
      cancellationReason: null,
      failureReason: null,
    })
  })

  it('rejects an If-Match header that is not a run version instead of ignoring it', async () => {
    const store = createMemoryRunApiStore()
    const created = await store.create({
      repositoryId: REPO_A,
      sourceSha: SHA_A,
      idempotencyKey: 'k-if-match',
      userId: 'user-1',
    })
    const app = buildApp(store)
    for (const [path, body] of [
      ['stop', undefined],
      ['escalate', { reason: 'Needs a maintainer' }],
      ['hitl', { action: 'approve' }],
    ] as const) {
      const res = await app.request(`/${created.run.id}/${path}`, {
        method: 'POST',
        headers: {
          ...authHeader(),
          'If-Match': 'W/"5"',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      assert.equal(res.status, 400, `${path} must reject a malformed If-Match`)
    }
    const after = await store.detail('user-1', created.run.id)
    assert.equal(after?.run.status, created.run.status)
  })
})
