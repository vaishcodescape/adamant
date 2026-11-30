import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'
import { RunObservabilitySummarySchema } from '@adamant/contract'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import { buildRunObservabilitySummary } from '../../server/api/services/run-observability.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import { type Db } from '../../server/db/client.ts'
import {
  CORRELATION_ID_HEADER,
  deriveWebhookCorrelationId,
  extractCorrelationIdFromHeaders,
  normalizeCorrelationId,
} from '../../server/shared/correlation.ts'
import { createPostgresRecorder } from '../../server/worker/recorder.ts'

describe('E8 US-08 — Run Tracing & Correlation Propagation', () => {
  afterEach(() => {
    delete process.env.GITHUB_WEBHOOK_SECRET
  })

  it('validates correlation IDs strictly and rejects malformed or secret-shaped inputs', () => {
    assert.equal(normalizeCorrelationId('trace-abc_123:45'), 'trace-abc_123:45')
    assert.equal(normalizeCorrelationId('  corr-trimmed  '), 'corr-trimmed')
    assert.equal(normalizeCorrelationId('bad header\nwith newline'), null)
    assert.equal(normalizeCorrelationId('x'.repeat(65)), null)
    assert.equal(normalizeCorrelationId('ghp_1234567890abcdef12345678'), null)
    assert.equal(normalizeCorrelationId('sk-proj-1234567890abcdef1234'), null)
    assert.equal(normalizeCorrelationId('Bearer_1234567890abcdef'), null)

    const headers = new Headers({
      [CORRELATION_ID_HEADER]: 'trace-header-001',
    })
    assert.equal(extractCorrelationIdFromHeaders(headers), 'trace-header-001')
    assert.equal(deriveWebhookCorrelationId('delivery-9988', null), 'gh-delivery-9988')
  })

  it('propagates x-adamant-correlation-id from POST /runs into run.queued audit events and buildRunObservabilitySummary', async () => {
    const store = createMemoryRunApiStore()
    const route = createRunsRoute(
      store,
      createAuthMiddleware({
        authenticate: async (token) =>
          token === 'tok-1' ? { sessionId: 'sess-1', userId: 'user-1' } : null,
      }),
    )

    const createRes = await route.request('/', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok-1',
        'content-type': 'application/json',
        'idempotency-key': 'corr-test-1',
        [CORRELATION_ID_HEADER]: 'corr-e2e-flow-77',
      },
      body: JSON.stringify({
        repositoryId: '11111111-1111-4111-8111-111111111111',
        sourceSha: 'a'.repeat(40),
      }),
    })

    assert.equal(createRes.status, 202)
    assert.equal(createRes.headers.get(CORRELATION_ID_HEADER), 'corr-e2e-flow-77')
    const { run } = (await createRes.json()) as { run: { id: string } }

    const detail = await store.detail('user-1', run.id)
    assert.ok(detail)
    assert.equal(detail.auditEvents[0]?.payload['correlationId'], 'corr-e2e-flow-77')

    const summary = buildRunObservabilitySummary({
      run: detail.run,
      auditEvents: detail.auditEvents,
    })
    RunObservabilitySummarySchema.parse(summary)
    assert.equal(summary.correlationId, 'corr-e2e-flow-77')
    assert.equal(summary.timeline[0]?.correlationId, 'corr-e2e-flow-77')
  })

  it('propagates webhook delivery correlation IDs onto queued runs and response headers', async () => {
    process.env.GITHUB_WEBHOOK_SECRET = 'corr-webhook-secret'
    const store = createMemoryWebhookStore()
    const service = createWebhookService({ store })
    const route = createGithubWebhookRoute(service)

    const body = JSON.stringify({
      action: 'completed',
      installation: { id: 99, account: { login: 'acme', type: 'Organization' } },
      repository: {
        id: 1234,
        name: 'eval',
        full_name: 'acme/eval',
        default_branch: 'main',
        owner: { login: 'acme' },
      },
      workflow_run: {
        conclusion: 'failure',
        head_sha: 'deadbeef',
        head_branch: 'main',
        head_repository: { id: 1234 },
      },
    })
    const sig = `sha256=${createHmac('sha256', 'corr-webhook-secret').update(body).digest('hex')}`

    const res = await route.request('/', {
      method: 'POST',
      body,
      headers: {
        'x-github-delivery': 'wh-deliv-42',
        'x-github-event': 'workflow_run',
        'x-hub-signature-256': sig,
      },
    })

    assert.equal(res.status, 202)
    assert.equal(res.headers.get(CORRELATION_ID_HEADER), 'gh-wh-deliv-42')
    assert.equal(store.queuedRuns[0]?.correlationId, 'gh-wh-deliv-42')
  })

  it('tags worker recorder audit events automatically with run correlationId', async () => {
    const inserted: Array<{ eventType: string; payload: Record<string, unknown> }> = []
    const mockDb = {
      insert() {
        return {
          values: async (val: { eventType: string; payload: Record<string, unknown> }) => {
            inserted.push(val)
          },
        }
      },
    } as unknown as Db

    const recorder = createPostgresRecorder(mockDb, {
      runId: 'run-worker-corr',
      repositoryId: 'repo-1',
      correlationId: 'corr-worker-99',
    })

    await recorder.audit('run.diagnosing', { stage: 'diagnose', attempt: 1 })
    await recorder.audit('git.pushed', { headSha: 'abc123', reconciled: true })

    assert.equal(inserted.length, 2)
    assert.equal(inserted[0]?.payload['correlationId'], 'corr-worker-99')
    assert.equal(inserted[1]?.payload['correlationId'], 'corr-worker-99')
  })
})
