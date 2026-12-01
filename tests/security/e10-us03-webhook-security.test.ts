import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'

const WEBHOOK_SECRET = 'e10-us03-webhook-secret'

function sign(raw: string): string {
  return `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`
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

describe('E10 US-03 — Webhook security, replay, payload validation & metadata sanitization', () => {
  afterEach(() => {
    delete process.env.GITHUB_WEBHOOK_SECRET
  })

  it('rejects missing/wrong-prefix signatures, invalid JSON scalars/arrays, and unsafe header formats', async () => {
    await withWebhookSecret(async () => {
      const store = createMemoryWebhookStore()
      const route = createGithubWebhookRoute(createWebhookService({ store }))

      const sha1Res = await route.request('/', {
        method: 'POST',
        body: '{}',
        headers: {
          'x-github-delivery': 'dlv-1',
          'x-github-event': 'ping',
          'x-hub-signature-256': `sha1=${'a'.repeat(40)}`,
        },
      })
      assert.equal(sha1Res.status, 401)

      const arrayPayload = JSON.stringify(['not-an-object'])
      const arrayRes = await route.request('/', {
        method: 'POST',
        body: arrayPayload,
        headers: {
          'x-github-delivery': 'dlv-array',
          'x-github-event': 'ping',
          'x-hub-signature-256': sign(arrayPayload),
        },
      })
      assert.equal(arrayRes.status, 400)

      const badDeliveryRes = await route.request('/', {
        method: 'POST',
        body: '{}',
        headers: {
          'x-github-delivery': '../traversal',
          'x-github-event': 'ping',
          'x-hub-signature-256': sign('{}'),
        },
      })
      assert.equal(badDeliveryRes.status, 400)

      const badEventRes = await route.request('/', {
        method: 'POST',
        body: '{}',
        headers: {
          'x-github-delivery': 'dlv-bad-event',
          'x-github-event': 'workflow_run;drop',
          'x-hub-signature-256': sign('{}'),
        },
      })
      assert.equal(badEventRes.status, 400)
      assert.equal(store.deliveries.size, 0)
    })
  })

  it('blocks duplicate delivery replays even when the payload mutates, and drops git-option head_sha & fork runs', async () => {
    await withWebhookSecret(async () => {
      const store = createMemoryWebhookStore()
      const route = createGithubWebhookRoute(createWebhookService({ store }))

      const baseRepo = {
        id: 101,
        name: 'app',
        full_name: 'acme/app',
        default_branch: 'main',
        owner: { login: 'acme' },
      }
      const inst = { id: 9, account: { login: 'acme', type: 'Organization' } }

      const validRed = JSON.stringify({
        action: 'completed',
        installation: inst,
        repository: baseRepo,
        workflow_run: {
          conclusion: 'failure',
          head_sha: 'a'.repeat(40),
          head_branch: 'main',
          head_repository: { id: 101 },
        },
      })

      const first = await route.request('/', {
        method: 'POST',
        body: validRed,
        headers: {
          'x-github-delivery': 'dlv-replay-1',
          'x-github-event': 'workflow_run',
          'x-hub-signature-256': sign(validRed),
        },
      })
      assert.equal(first.status, 202)
      assert.equal(store.enqueuedRuns.length, 1)

      // Replay with identical deliveryId and a second commit must still be ignored cleanly.
      const replayed = JSON.stringify({
        action: 'completed',
        installation: inst,
        repository: baseRepo,
        workflow_run: {
          conclusion: 'failure',
          head_sha: 'b'.repeat(40),
          head_branch: 'main',
          head_repository: { id: 101 },
        },
      })
      const second = await route.request('/', {
        method: 'POST',
        body: replayed,
        headers: {
          'x-github-delivery': 'dlv-replay-1',
          'x-github-event': 'workflow_run',
          'x-hub-signature-256': sign(replayed),
        },
      })
      assert.equal(second.status, 202)
      assert.deepEqual(await second.json(), { message: 'Duplicate delivery ignored' })
      assert.equal(store.enqueuedRuns.length, 1)

      // Option-like head_sha and fork repository events must NOT enqueue any heal run.
      for (const [id, sha, headRepoId] of [
        ['dlv-opt-sha', '--upload-pack=evil', 101],
        ['dlv-fork-pr', 'c'.repeat(40), 999],
      ] as const) {
        const body = JSON.stringify({
          action: 'completed',
          installation: inst,
          repository: baseRepo,
          workflow_run: {
            conclusion: 'failure',
            head_sha: sha,
            head_branch: 'main',
            head_repository: { id: headRepoId },
          },
        })
        const res = await route.request('/', {
          method: 'POST',
          body,
          headers: {
            'x-github-delivery': id,
            'x-github-event': 'workflow_run',
            'x-hub-signature-256': sign(body),
          },
        })
        assert.equal(res.status, 202)
      }
      assert.equal(store.enqueuedRuns.length, 1)
    })
  })

  it('strips non-https/credentialed html_url and redacts secrets in deploy workflow names', async () => {
    const store = createMemoryWebhookStore()
    let recordedPayload: Record<string, unknown> | undefined
    store.findAwaitingDeployRun = async () => 'run-cd-1'
    store.recordAudit = async (_runId, _eventType, payload) => {
      recordedPayload = payload
    }
    const service = createWebhookService({ store })

    await service.processEvent('dlv-deploy-sanitize', 'workflow_run', {
      action: 'completed',
      installation: { id: 9, account: { login: 'acme', type: 'Organization' } },
      repository: {
        id: 101,
        name: 'app',
        full_name: 'acme/app',
        default_branch: 'main',
        owner: { login: 'acme' },
      },
      workflow_run: {
        name: 'Deploy token ghp_1234567890abcdefghij',
        path: '.github/workflows/deploy.yml',
        conclusion: 'success',
        head_sha: 'd'.repeat(40),
        head_branch: 'main',
        head_repository: { id: 101 },
        html_url: 'javascript:alert(1)',
        created_at: new Date().toISOString(),
      },
    })

    assert.ok(recordedPayload)
    assert.equal(recordedPayload?.htmlUrl, undefined)
    assert.equal(String(recordedPayload?.workflowName).includes('ghp_'), false)
  })
})
