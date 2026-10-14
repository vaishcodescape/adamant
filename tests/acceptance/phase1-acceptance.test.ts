/**
 * Phase 1 acceptance demonstration — Shreya Patel (feat/phase1-acceptance)
 *
 * Proves every bullet in Omi's message. Runs in-memory: no Docker, no GitHub
 * App, no OpenAI key needed.
 *
 * Run:  node --test tests/acceptance/phase1-acceptance.test.ts
 *  or:  pnpm test (picks it up automatically)
 */

import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import {
  createWebhookService,
  DuplicateDeliveryError,
} from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'
import { assertAllowed, GitWorkspace } from '../../server/worker/git.ts'

// ─── helpers ─────────────────────────────────────────────────────────────────

const WEBHOOK_SECRET = 'acceptance-test-secret'

function sign(body: string): string {
  return 'sha256=' + createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex')
}

const installation = { id: 1, account: { login: 'vaishcodescape', type: 'Organization' } }
const repository = {
  id: 42,
  name: 'eval-repo',
  full_name: 'vaishcodescape/eval-repo',
  default_branch: 'main',
  owner: { login: 'vaishcodescape' },
}

function freshService() {
  const store = createMemoryWebhookStore()
  const webhooks = createWebhookService({ store })
  return { store, enqueued: store.enqueuedRuns, webhooks }
}

function freshRoute(webhooks = freshService().webhooks) {
  return createGithubWebhookRoute(webhooks)
}

function post(
  route: ReturnType<typeof createGithubWebhookRoute>,
  payload: unknown,
  event: string,
  deliveryId = `delivery-${randomUUID()}`,
) {
  const body = JSON.stringify(payload)
  return route.request('/', {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': sign(body),
    },
  })
}

function failedWorkflowPayload(sha = randomBytes(20).toString('hex')) {
  return {
    action: 'completed',
    installation,
    repository,
    workflow_run: {
      conclusion: 'failure',
      head_sha: sha,
      head_branch: 'main',
      head_repository: { id: repository.id },
    },
  }
}

async function withSecret(fn: () => Promise<void>) {
  const prev = process.env.GITHUB_WEBHOOK_SECRET
  process.env.GITHUB_WEBHOOK_SECRET = WEBHOOK_SECRET
  try {
    await fn()
  } finally {
    if (prev === undefined) delete process.env.GITHUB_WEBHOOK_SECRET
    else process.env.GITHUB_WEBHOOK_SECRET = prev
  }
}

// ─── Bullet 1: failed eval check → exactly one run ───────────────────────────

describe('bullet 1 — failed eval check starts exactly one run', () => {
  it('a failed workflow_run creates a queued run and enqueues graph_step', async () => {
    const { store, enqueued, webhooks } = freshService()
    const sha = randomBytes(20).toString('hex')

    const result = await webhooks.processEvent(
      'delivery-acceptance-1',
      'workflow_run',
      failedWorkflowPayload(sha),
    )

    // One run created
    assert.match(result.runId ?? '', /^[0-9a-f-]{36}$/i)
    assert.equal(store.queuedRuns.length, 1)
    assert.equal(store.queuedRuns[0]?.sourceSha, sha)
    // graph_step enqueued for the worker
    assert.deepEqual(enqueued, [result.runId])
  })

  it('a green build is silently ignored — no run, no enqueue', async () => {
    const { store, enqueued, webhooks } = freshService()

    const result = await webhooks.processEvent('delivery-green', 'workflow_run', {
      action: 'completed',
      installation,
      repository,
      workflow_run: {
        conclusion: 'success',
        head_sha: randomBytes(20).toString('hex'),
        head_branch: 'main',
        head_repository: { id: repository.id },
      },
    })

    assert.equal(result.runId, null)
    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
  })
})

// ─── Bullet 2: push is only to adamant/{run_id} ──────────────────────────────

describe('bullet 2 — push is only to adamant/{run_id}', () => {
  it('assertAllowed blocks force-push (-f)', () => {
    assert.throws(
      () => assertAllowed(['push', '-f', 'origin', 'adamant/run-1']),
      /Force pushing is denied/,
    )
  })

  it('assertAllowed blocks --force flag', () => {
    assert.throws(() => assertAllowed(['push', '--force', 'origin', 'adamant/run-1']), /denied/)
  })

  it('assertAllowed blocks force refspec (+HEAD:...)', () => {
    assert.throws(
      () => assertAllowed(['push', 'origin', '+HEAD:refs/heads/adamant/run-1']),
      /Force pushing is denied/,
    )
  })

  it("GitWorkspace.push() denies a branch that is not this run's branch", async () => {
    const exec = async () => ({ code: 0, stdout: '', stderr: '' })
    const ws = new GitWorkspace({
      runId: 'my-run-id',
      dir: '/tmp/adamant-test',
      owner: 'vaishcodescape',
      name: 'eval-repo',
      token: async () => 'tok',
      exec,
    })
    // Trying to push to 'main' must fail
    await assert.rejects(ws.push('main'), /Unauthorized push/)
    // Trying to push to another run's branch must also fail
    await assert.rejects(ws.push('adamant/someone-elses-run'), /Unauthorized push/)
  })

  it("GitWorkspace.push() allows only the run's own branch (no network call)", async () => {
    let pushedArgs: readonly string[] | undefined
    const exec = async (args: readonly string[]) => {
      pushedArgs = args
      return { code: 0, stdout: '', stderr: '' }
    }
    const runId = randomUUID()
    const ws = new GitWorkspace({
      runId,
      dir: '/tmp/adamant-test',
      owner: 'vaishcodescape',
      name: 'eval-repo',
      token: async () => 'tok',
      exec,
    })
    // Must not throw
    await ws.push(`adamant/${runId}`)
    // The refspec pushed must be the run's own branch
    assert.ok(
      pushedArgs?.some((a) => typeof a === 'string' && a.includes(`adamant/${runId}`)),
      'refspec must contain adamant/{run_id}',
    )
  })
})

// ─── Bullet 3: only the PR for that run is merged ────────────────────────────
// (enforced by webhookService.handlePullRequest — it only confirms a run that
//  Adamant previously published; it never merges anything itself)

describe('bullet 3 — only our own PR is confirmed as succeeded', () => {
  it('a merged PR for a run we opened marks that run succeeded', async () => {
    const { store, webhooks } = freshService()
    store.publishedPrs.set('repository-42#7', 'run-abc')

    const result = await webhooks.processEvent('delivery-our-merge', 'pull_request', {
      action: 'closed',
      installation,
      repository,
      pull_request: { merged: true, number: 7 },
    })

    assert.equal(result.runId, null) // merge never starts a new run
    assert.equal(store.runStatuses.get('run-abc'), 'succeeded')
  })

  it('a merged PR we did not open leaves all runs untouched', async () => {
    const { store, webhooks } = freshService()
    // Store a different PR (PR #99) as ours
    store.publishedPrs.set('repository-42#99', 'run-xyz')

    await webhooks.processEvent('delivery-their-merge', 'pull_request', {
      action: 'closed',
      installation,
      repository,
      pull_request: { merged: true, number: 55 }, // not ours
    })

    // run-xyz must not change status
    assert.equal(store.runStatuses.get('run-xyz'), undefined)
    assert.equal(store.runStatuses.size, 0)
  })
})

// ─── Bullet 4: unsupported case gives up correctly ───────────────────────────

describe('bullet 4 — unsupported cases give up (ignored, not crashed)', () => {
  it('a CI failure on a fork is ignored (head_repository.id ≠ repository.id)', async () => {
    const { store, enqueued, webhooks } = freshService()

    const result = await webhooks.processEvent('delivery-fork', 'workflow_run', {
      action: 'completed',
      installation,
      repository,
      workflow_run: {
        conclusion: 'failure',
        head_sha: randomBytes(20).toString('hex'),
        head_branch: 'main',
        head_repository: { id: 999 }, // fork — different id
      },
    })

    assert.equal(result.runId, null)
    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
  })

  it('a CI failure on a feature branch is ignored', async () => {
    const { store, enqueued, webhooks } = freshService()

    const result = await webhooks.processEvent('delivery-branch', 'workflow_run', {
      action: 'completed',
      installation,
      repository,
      workflow_run: {
        conclusion: 'failure',
        head_sha: randomBytes(20).toString('hex'),
        head_branch: 'feat/some-feature', // not default branch
        head_repository: { id: repository.id },
      },
    })

    assert.equal(result.runId, null)
    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
  })

  it('a CI failure on our own adamant/* branch is ignored (no heal loop)', async () => {
    const { store, enqueued, webhooks } = freshService()
    const runId = randomUUID()

    const result = await webhooks.processEvent('delivery-our-branch', 'workflow_run', {
      action: 'completed',
      installation,
      repository,
      workflow_run: {
        conclusion: 'failure',
        head_sha: randomBytes(20).toString('hex'),
        head_branch: `adamant/${runId}`, // our own branch — must not loop
        head_repository: { id: repository.id },
      },
    })

    assert.equal(result.runId, null)
    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
  })
})

// ─── Bullet 5: duplicate webhook creates no second run ───────────────────────

describe('bullet 5 — duplicate webhook creates no second run', () => {
  it('resending the same delivery id throws DuplicateDeliveryError', async () => {
    const { webhooks, store } = freshService()
    const payload = failedWorkflowPayload()

    // First delivery is fine
    const first = await webhooks.processEvent('delivery-dup', 'workflow_run', payload)
    assert.ok(first.runId)
    assert.equal(store.queuedRuns.length, 1)

    // Same delivery id must be rejected before it can create a second run
    await assert.rejects(
      webhooks.processEvent('delivery-dup', 'workflow_run', payload),
      DuplicateDeliveryError,
    )
    assert.equal(store.queuedRuns.length, 1)
  })

  it('the HTTP layer returns 202 with "Duplicate delivery ignored" for a replay', async () => {
    await withSecret(async () => {
      const route = freshRoute()
      const payload = failedWorkflowPayload()
      const deliveryId = `dup-http-${randomUUID()}`

      const first = await post(route, payload, 'workflow_run', deliveryId)
      assert.equal(first.status, 202)

      const second = await post(route, payload, 'workflow_run', deliveryId)
      assert.equal(second.status, 202)
      assert.deepEqual(await second.json(), { message: 'Duplicate delivery ignored' })
    })
  })
})

// ─── Bullet 6: an unrelated PR is never merged ───────────────────────────────

describe('bullet 6 — an unrelated PR remains untouched', () => {
  it('a PR merge event for an unknown number records the delivery but starts nothing', async () => {
    const { store, enqueued, webhooks } = freshService()

    await webhooks.processEvent('delivery-unrelated-pr', 'pull_request', {
      action: 'closed',
      installation,
      repository,
      pull_request: { merged: true, number: 77 },
    })

    // The audit trail records the event so adamant watch can show it
    assert.deepEqual(store.audits, [{ runId: null, eventType: 'pull_request.merged' }])
    // No run created or modified
    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
    assert.equal(store.runStatuses.size, 0)
  })
})
