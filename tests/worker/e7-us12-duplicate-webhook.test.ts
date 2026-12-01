import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'

const WEBHOOK_SECRET = 'e7-us12-webhook-secret'

function signBody(body: string): string {
  return `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex')}`
}

async function withWebhookSecret(fn: () => Promise<void>) {
  const prev = process.env.GITHUB_WEBHOOK_SECRET
  process.env.GITHUB_WEBHOOK_SECRET = WEBHOOK_SECRET
  try {
    await fn()
  } finally {
    if (prev === undefined) delete process.env.GITHUB_WEBHOOK_SECRET
    else process.env.GITHUB_WEBHOOK_SECRET = prev
  }
}

function failedWorkflowBody(opts: {
  headSha: string
  repoId?: number
  repoName?: string
  workflowName?: string
}) {
  const repoId = opts.repoId ?? 9001
  const repoName = opts.repoName ?? 'octo/eval'
  return JSON.stringify({
    action: 'completed',
    installation: { id: 77, account: { login: 'octo', type: 'Organization' } },
    repository: {
      id: repoId,
      name: repoName.split('/')[1] ?? 'eval',
      full_name: repoName,
      default_branch: 'main',
      owner: { login: repoName.split('/')[0] ?? 'octo' },
    },
    workflow_run: {
      id: 500,
      name: opts.workflowName ?? 'CI',
      path: '.github/workflows/ci.yml',
      head_sha: opts.headSha,
      head_branch: 'main',
      head_repository: { id: repoId },
      conclusion: 'failure',
    },
  })
}

describe('E7 US-12 — Duplicate Webhook Delivery & Idempotency', () => {
  it('deduplicates replayed identical X-GitHub-Delivery events cleanly with 202', async () => {
    await withWebhookSecret(async () => {
      const store = createMemoryWebhookStore()
      const service = createWebhookService({ store })
      const route = createGithubWebhookRoute(service)

      const body = failedWorkflowBody({ headSha: 'a'.repeat(40) })
      const headers = {
        'content-type': 'application/json',
        'x-github-event': 'workflow_run',
        'x-github-delivery': 'deliv-replay-1',
        'x-hub-signature-256': signBody(body),
      }

      const responses = await Promise.all(
        Array.from({ length: 5 }, () => route.request('/', { method: 'POST', body, headers })),
      )
      const statuses = responses.map((r) => r.status).sort((a, b) => a - b)

      // Accepted / processed once and duplicate deliveries answered idempotently with 202
      assert.ok(statuses.every((s) => s === 202))
      assert.equal(store.enqueuedRuns.length, 1)
      assert.equal(store.queuedRuns.length, 1)
      assert.equal(store.deliveries.size, 1)
      assert.equal(store.audits.filter((a) => a.eventType === 'run.queued').length, 1)
    })
  })

  it('prevents duplicate runs across distinct delivery IDs sharing workflow_run:sha while scoping per repository', async () => {
    await withWebhookSecret(async () => {
      const store = createMemoryWebhookStore()
      const service = createWebhookService({ store })
      const route = createGithubWebhookRoute(service)
      const sha = 'b'.repeat(40)

      const bodyWorkflow1 = failedWorkflowBody({ headSha: sha, workflowName: 'Unit Tests' })
      const bodyWorkflow2 = failedWorkflowBody({ headSha: sha, workflowName: 'Lint' })

      const r1 = await route.request('/', {
        method: 'POST',
        body: bodyWorkflow1,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'workflow_run',
          'x-github-delivery': 'deliv-wf-1',
          'x-hub-signature-256': signBody(bodyWorkflow1),
        },
      })
      const r2 = await route.request('/', {
        method: 'POST',
        body: bodyWorkflow2,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'workflow_run',
          'x-github-delivery': 'deliv-wf-2',
          'x-hub-signature-256': signBody(bodyWorkflow2),
        },
      })

      assert.equal(r1.status, 202)
      assert.equal(r2.status, 202)
      assert.equal(store.deliveries.size, 2)
      // Single heal queued per (repositoryId, workflow_run:{sha})
      assert.equal(store.enqueuedRuns.length, 1)

      // Different repository sharing same commit SHA gets its own repo-scoped run
      const forkBody = failedWorkflowBody({ headSha: sha, repoId: 9002, repoName: 'fork/eval' })
      const r3 = await route.request('/', {
        method: 'POST',
        body: forkBody,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'workflow_run',
          'x-github-delivery': 'deliv-fork-1',
          'x-hub-signature-256': signBody(forkBody),
        },
      })
      assert.equal(r3.status, 202)
      assert.equal(store.enqueuedRuns.length, 2)
    })
  })

  it('recovers cleanly when transient webhook enqueue fails inside transaction and rejects bad signatures', async () => {
    await withWebhookSecret(async () => {
      const store = createMemoryWebhookStore()
      const injector = createTestFaultInjector([
        {
          checkpoint: 'webhook.run.enqueue',
          trigger: { kind: 'once' },
          action: {
            kind: 'throw',
            error: () => new Error('simulated transient DB failure mid-webhook'),
          },
        },
      ])

      const processedStatuses: string[] = []
      let committedDeliveries = new Set<string>()
      let committedRuns = 0

      const txStore: typeof store = {
        ...store,
        async transaction(cb) {
          const snapshotDeliveries = new Set(committedDeliveries)
          const snapshotEnqueued = store.enqueuedRuns.length
          try {
            const result = await cb({
              ...store,
              recordDelivery: async (input) => {
                if (snapshotDeliveries.has(input.deliveryId)) return false
                snapshotDeliveries.add(input.deliveryId)
                return true
              },
              createQueuedRun: async (input) => {
                await injector.check('webhook.run.enqueue', { operation: input.idempotencyKey })
                return store.createQueuedRun(input)
              },
              markDeliveryProcessed: async (_id, status) => {
                processedStatuses.push(status)
              },
            })
            committedDeliveries = snapshotDeliveries
            committedRuns = store.enqueuedRuns.length
            return result
          } catch (err) {
            store.enqueuedRuns.length = snapshotEnqueued
            throw err
          }
        },
      }

      const route = createGithubWebhookRoute(createWebhookService({ store: txStore }))
      const body = failedWorkflowBody({ headSha: 'c'.repeat(40) })

      // 1. Bad signature fails closed immediately with 401
      const badSig = await route.request('/', {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'workflow_run',
          'x-github-delivery': 'deliv-retry-1',
          'x-hub-signature-256': 'sha256=deadbeef',
        },
      })
      assert.equal(badSig.status, 401)
      assert.equal(committedRuns, 0)

      // 2. First attempt hits injected transient TX fault -> rolls back cleanly & answers 500 so GitHub retries
      const failedRes = await route.request('/', {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'workflow_run',
          'x-github-delivery': 'deliv-retry-1',
          'x-hub-signature-256': signBody(body),
        },
      })
      assert.equal(failedRes.status, 500)
      assert.equal(committedDeliveries.has('deliv-retry-1'), false)
      assert.equal(committedRuns, 0)

      // 3. GitHub redelivery succeeds cleanly and audits 'processed'
      const retryRes = await route.request('/', {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'workflow_run',
          'x-github-delivery': 'deliv-retry-1',
          'x-hub-signature-256': signBody(body),
        },
      })
      assert.equal(retryRes.status, 202)
      assert.equal(committedDeliveries.has('deliv-retry-1'), true)
      assert.equal(committedRuns, 1)
      assert.deepEqual(processedStatuses, ['processed'])
    })
  })
})
