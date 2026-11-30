import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import {
  createWebhookService,
  DuplicateDeliveryError,
} from '../../server/api/services/webhookService.ts'
import {
  createMemoryWebhookStore,
  type MemoryWebhookStore,
} from '../../server/api/services/webhookStore.ts'

const secret = 'test-webhook-secret'

const installation = { id: 99, account: { login: 'acme', type: 'Organization' } }
const repository = {
  id: 1234,
  name: 'eval',
  full_name: 'acme/eval',
  default_branch: 'main',
  owner: { login: 'acme' },
}

function service() {
  const store = createMemoryWebhookStore()
  const webhooks = createWebhookService({
    store,
  })

  return { store, enqueued: store.enqueuedRuns, webhooks }
}

function sign(body: string) {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

function post(
  route: ReturnType<typeof createGithubWebhookRoute>,
  body: string,
  headers: Record<string, string>,
) {
  return route.request('/', { method: 'POST', body, headers })
}

async function withSecret(fn: () => Promise<void>) {
  const previous = process.env.GITHUB_WEBHOOK_SECRET
  process.env.GITHUB_WEBHOOK_SECRET = secret
  try {
    await fn()
  } finally {
    if (previous === undefined) delete process.env.GITHUB_WEBHOOK_SECRET
    else process.env.GITHUB_WEBHOOK_SECRET = previous
  }
}

describe('GitHub webhook', () => {
  afterEach(() => {
    delete process.env.GITHUB_WEBHOOK_SECRET
  })

  it('refuses to accept deliveries when the webhook secret is unset', async () => {
    delete process.env.GITHUB_WEBHOOK_SECRET
    const response = await post(createGithubWebhookRoute(service().webhooks), '{}', {
      'x-github-delivery': 'delivery-no-secret',
      'x-github-event': 'ping',
      'x-hub-signature-256': 'sha256=abc',
    })

    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), { error: 'Server configuration error' })
  })

  it('rejects a missing delivery id, a missing event name, and a bad signature', async () => {
    await withSecret(async () => {
      const { store, webhooks } = service()
      const route = createGithubWebhookRoute(webhooks)
      const missing = await post(route, '{}', {
        'x-github-event': 'ping',
        'x-hub-signature-256': sign('{}'),
      })
      assert.equal(missing.status, 400)

      const unnamed = await post(route, '{}', {
        'x-github-delivery': 'delivery-no-event',
        'x-hub-signature-256': sign('{}'),
      })
      assert.equal(unnamed.status, 400)
      assert.equal(store.deliveries.size, 0)

      const body = JSON.stringify({ zen: 'keep it logically awesome' })
      const bad = await post(route, body, {
        'x-github-delivery': 'delivery-bad-sig',
        'x-github-event': 'ping',
        'x-hub-signature-256': 'sha256=deadbeef',
      })
      assert.equal(bad.status, 401)
      assert.deepEqual(await bad.json(), { error: 'Invalid signature' })
    })
  })

  it('stores no delivery for a body that fails the signature check', async () => {
    await withSecret(async () => {
      const { store, webhooks } = service()
      const body = JSON.stringify({ zen: 'tampered' })
      const response = await post(createGithubWebhookRoute(webhooks), body, {
        'x-github-delivery': 'delivery-tampered',
        'x-github-event': 'ping',
        'x-hub-signature-256': sign('something else'),
      })

      assert.equal(response.status, 401)
      assert.equal(store.deliveries.size, 0)
    })
  })

  it('rejects a signed body that is not JSON', async () => {
    await withSecret(async () => {
      const body = '{not-json'
      const response = await post(createGithubWebhookRoute(service().webhooks), body, {
        'x-github-delivery': 'delivery-bad-json',
        'x-github-event': 'ping',
        'x-hub-signature-256': sign(body),
      })
      assert.equal(response.status, 400)
    })
  })

  it('accepts a signed ping and ignores a replay of the same delivery', async () => {
    await withSecret(async () => {
      const { store, webhooks } = service()
      const route = createGithubWebhookRoute(webhooks)
      const body = JSON.stringify({ zen: 'keep it logically awesome' })
      const headers = {
        'x-github-delivery': 'delivery-ping',
        'x-github-event': 'ping',
        'x-hub-signature-256': sign(body),
      }
      const first = await post(route, body, headers)
      const second = await post(route, body, headers)

      assert.equal(first.status, 202)
      assert.deepEqual(await first.json(), { message: 'Accepted' })
      assert.equal(second.status, 202)
      assert.deepEqual(await second.json(), { message: 'Duplicate delivery ignored' })
      assert.equal(
        store.deliveries.get('delivery-ping')?.payloadDigest,
        createHash('sha256').update(body).digest('hex'),
      )
    })
  })
})

describe('webhook triggers a heal', () => {
  const failedRun = {
    conclusion: 'failure',
    head_sha: 'deadbeef',
    head_branch: 'main',
    head_repository: { id: repository.id },
  }
  const failedWorkflow = {
    action: 'completed',
    installation,
    repository,
    workflow_run: failedRun,
  }

  it('queues a run and enqueues graph_step for a failed workflow run', async () => {
    const { store, enqueued, webhooks } = service()

    const result = await webhooks.processEvent('delivery-red', 'workflow_run', failedWorkflow)

    assert.match(result.runId ?? '', /^[0-9a-f-]{36}$/i)
    assert.deepEqual(enqueued, [result.runId])
    assert.equal(store.queuedRuns.length, 1)
    assert.deepEqual(
      {
        sourceSha: store.queuedRuns[0]?.sourceSha,
        repositoryId: store.queuedRuns[0]?.repositoryId,
        idempotencyKey: store.queuedRuns[0]?.idempotencyKey,
      },
      {
        sourceSha: 'deadbeef',
        repositoryId: 'repository-1234',
        idempotencyKey: 'workflow_run:deadbeef',
      },
    )
  })

  it('writes the delivery before the run, so a replay cannot start a second one', async () => {
    const { store, enqueued, webhooks } = service()

    await webhooks.processEvent('delivery-red', 'workflow_run', failedWorkflow)
    await assert.rejects(
      webhooks.processEvent('delivery-red', 'workflow_run', failedWorkflow),
      DuplicateDeliveryError,
    )

    assert.equal(store.queuedRuns.length, 1)
    assert.equal(enqueued.length, 1)
  })

  it('starts nothing for a green build or a workflow still running', async () => {
    const { store, enqueued, webhooks } = service()

    const green = await webhooks.processEvent('delivery-green', 'workflow_run', {
      ...failedWorkflow,
      workflow_run: { ...failedRun, conclusion: 'success' },
    })
    const running = await webhooks.processEvent('delivery-running', 'workflow_run', {
      ...failedWorkflow,
      action: 'requested',
    })

    assert.equal(green.runId, null)
    assert.equal(running.runId, null)
    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
  })

  it('does not queue a run it cannot scope to a repository', async () => {
    const { store, enqueued, webhooks } = service()

    const result = await webhooks.processEvent('delivery-unbound', 'workflow_run', {
      action: 'completed',
      workflow_run: failedRun,
    })

    assert.equal(result.runId, null)
    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
  })

  it('starts one heal per commit when several workflows fail on it', async () => {
    const { store, enqueued, webhooks } = service()

    const first = await webhooks.processEvent('delivery-ci', 'workflow_run', failedWorkflow)
    const second = await webhooks.processEvent('delivery-lint', 'workflow_run', failedWorkflow)

    assert.ok(first.runId)
    assert.equal(second.runId, null)
    assert.equal(store.queuedRuns.length, 1)
    assert.equal(enqueued.length, 1)
    assert.equal(store.deliveries.has('delivery-lint'), true)
  })

  it('starts a heal in each repository that fails on the same commit', async () => {
    const { store, enqueued, webhooks } = service()
    // A fork with the App installed has its upstream's SHAs and its own CI.
    const fork = { ...repository, id: 5678, full_name: 'acme/eval-fork', name: 'eval-fork' }

    const upstream = await webhooks.processEvent('delivery-up', 'workflow_run', failedWorkflow)
    const forked = await webhooks.processEvent('delivery-fork', 'workflow_run', {
      ...failedWorkflow,
      repository: fork,
      workflow_run: { ...failedRun, head_repository: { id: fork.id } },
    })

    assert.ok(upstream.runId)
    assert.ok(forked.runId)
    assert.deepEqual(
      store.queuedRuns.map((run) => [run.repositoryId, run.idempotencyKey]),
      [
        ['repository-1234', 'workflow_run:deadbeef'],
        ['repository-5678', 'workflow_run:deadbeef'],
      ],
    )
    assert.deepEqual(enqueued, [upstream.runId, forked.runId])
  })

  it('never heals a failure that would merge commits from elsewhere', async () => {
    const { store, enqueued, webhooks } = service()
    const cases = {
      'fork pull request': { head_branch: 'main', head_repository: { id: 999 } },
      'feature branch': { head_branch: 'feature/login' },
      'our own heal PR': { head_branch: 'adamant/00000000-0000-0000-0000-000000000000' },
      'no head branch': { head_branch: null },
      'no head repository': { head_repository: null },
    }

    for (const [name, override] of Object.entries(cases)) {
      const result = await webhooks.processEvent(`delivery-${name}`, 'workflow_run', {
        ...failedWorkflow,
        workflow_run: { ...failedRun, head_sha: name, ...override },
      })
      assert.equal(result.runId, null, name)
    }

    assert.equal(store.queuedRuns.length, 0)
    assert.equal(enqueued.length, 0)
  })

  it('records a merged pull request of ours without starting a heal', async () => {
    const { store, enqueued, webhooks } = service()
    store.publishedPrs.set('repository-1234#42', 'run-1')
    store.publishedHeads.set('run-1', {
      headSha: 'abc123',
      headRef: 'adamant/run-1',
      headRepoFullName: 'acme/eval',
      owner: 'acme',
      name: 'eval',
    })

    const merged = await webhooks.processEvent('delivery-merged', 'pull_request', {
      action: 'closed',
      installation,
      repository,
      pull_request: {
        merged: true,
        number: 42,
        head: { sha: 'abc123', ref: 'adamant/run-1', repo: { full_name: 'acme/eval' } },
      },
    })

    assert.equal(merged.runId, null)
    assert.equal(enqueued.length, 0)
    assert.equal(store.runStatuses.get('run-1'), 'succeeded')
    assert.deepEqual(store.audits, [{ runId: 'run-1', eventType: 'pull_request.merged' }])
  })

  it('does not mark a run succeeded when the merged head is not the tested commit', async () => {
    const { store, webhooks } = service()
    store.publishedPrs.set('repository-1234#42', 'run-1')
    store.runStatuses.set('run-1', 'awaiting_hitl')
    store.publishedHeads.set('run-1', {
      headSha: 'abc123',
      headRef: 'adamant/run-1',
      headRepoFullName: 'acme/eval',
      owner: 'acme',
      name: 'eval',
    })

    await webhooks.processEvent('delivery-wrong-head', 'pull_request', {
      action: 'closed',
      installation,
      repository,
      pull_request: {
        merged: true,
        number: 42,
        head: { sha: 'deadbeef', ref: 'adamant/run-1', repo: { full_name: 'acme/eval' } },
      },
    })

    assert.equal(store.runStatuses.get('run-1'), 'awaiting_hitl')
  })

  const mergedAt = new Date('2026-11-15T10:00:00Z')
  const deployPath = '.github/workflows/deploy.yml'

  function mergedCdHeal(
    store: MemoryWebhookStore,
    runId = 'run-cd-1',
    path = deployPath,
    mergeCommit = 'cafe1234',
  ) {
    store.runRepos.set(runId, 'repository-1234')
    store.runKinds.set(runId, 'cd')
    store.runStatuses.set(runId, 'succeeded')
    store.deployWorkflows.set(runId, path)
    store.mergedAtByRun.set(runId, mergedAt)
    store.mergeCommitByRun.set(runId, mergeCommit)
  }

  const deployRun = (overrides: Record<string, unknown>) => ({
    action: 'completed',
    installation,
    repository,
    workflow_run: {
      name: 'Deploy to Production',
      path: deployPath,
      conclusion: 'success',
      head_sha: 'cafe1234',
      head_branch: 'main',
      head_repository: { id: repository.id },
      run_started_at: '2026-11-15T10:05:00Z',
      ...overrides,
    },
  })

  it('records deploy recovered on a merged cd heal when the next deploy workflow succeeds', async () => {
    const { store, webhooks } = service()
    mergedCdHeal(store)

    const result = await webhooks.processEvent(
      'delivery-deploy-pass',
      'workflow_run',
      deployRun({}),
    )

    assert.equal(result.runId, 'run-cd-1')
    assert.ok(
      store.audits.some((a) => a.runId === 'run-cd-1' && a.eventType === 'run.deploy_recovered'),
    )
  })

  it('records deploy still failing on a merged cd heal, and still heals the new failure', async () => {
    const { store, enqueued, webhooks } = service()
    mergedCdHeal(store)

    await webhooks.processEvent(
      'delivery-deploy-fail',
      'workflow_run',
      deployRun({ conclusion: 'failure' }),
    )

    assert.ok(
      store.audits.some((a) => a.runId === 'run-cd-1' && a.eventType === 'run.deploy_failed'),
    )
    assert.equal(enqueued.length, 1)
  })

  it('settles a deploy found only by its environment, whatever the workflow is called', async () => {
    const { store, webhooks } = service()
    mergedCdHeal(store, 'run-cd-1', '.github/workflows/ship.yml')

    const result = await webhooks.processEvent(
      'delivery-ship',
      'workflow_run',
      deployRun({ name: 'Ship', path: '.github/workflows/ship.yml' }),
    )

    assert.equal(result.runId, 'run-cd-1')
  })

  it('does not let another workflow settle the heal, deploy-named or not', async () => {
    const { store, webhooks } = service()
    mergedCdHeal(store)

    for (const [delivery, run] of [
      ['delivery-ci', { name: 'Test and Lint', path: '.github/workflows/test.yml' }],
      ['delivery-docs', { name: 'Publish docs', path: '.github/workflows/publish-docs.yml' }],
    ] as const) {
      const result = await webhooks.processEvent(delivery, 'workflow_run', deployRun(run))
      assert.equal(result.runId, null)
    }
    assert.ok(!store.audits.some((a) => a.eventType === 'run.deploy_recovered'))
  })

  it('does not credit the fix with a deploy run that started before it merged', async () => {
    const { store, webhooks } = service()
    mergedCdHeal(store)

    const result = await webhooks.processEvent(
      'delivery-early',
      'workflow_run',
      deployRun({ run_started_at: '2026-11-15T09:55:00Z' }),
    )

    assert.equal(result.runId, null)
    assert.ok(!store.audits.some((a) => a.eventType === 'run.deploy_recovered'))
  })

  it('keeps a merged pull request that is not ours for the CLI feed', async () => {
    const { store, enqueued, webhooks } = service()

    await webhooks.processEvent('delivery-theirs', 'pull_request', {
      action: 'closed',
      installation,
      repository,
      pull_request: { merged: true, number: 43 },
    })

    assert.deepEqual(store.audits, [{ runId: null, eventType: 'pull_request.merged' }])
    assert.equal(store.runStatuses.size, 0)
    assert.equal(enqueued.length, 0)
    assert.equal(store.deliveries.has('delivery-theirs'), true)
  })

  it('ignores a pull request that closed without merging', async () => {
    const { store, webhooks } = service()

    await webhooks.processEvent('delivery-closed', 'pull_request', {
      action: 'closed',
      installation,
      repository,
      pull_request: { merged: false, number: 44 },
    })

    assert.deepEqual(store.audits, [])
  })

  it('binds the installation and repository from an installation event', async () => {
    const { store, webhooks } = service()

    await webhooks.processEvent('delivery-install', 'installation', {
      action: 'created',
      installation,
      repository,
    })

    assert.equal(store.deliveries.get('delivery-install')?.repositoryId, 'repository-1234')
    assert.equal(store.deliveries.get('delivery-install')?.installationId, 'installation-99')
  })

  it("records the account's GitHub id, which links the installation to its owner", async () => {
    const { store, webhooks } = service()

    await webhooks.processEvent('delivery-owner', 'installation', {
      action: 'created',
      installation: { id: 99, account: { id: 4242, login: 'acme', type: 'User' } },
      repository,
    })
    await webhooks.processEvent('delivery-no-id', 'installation_repositories', {
      action: 'added',
      installation,
      repositories_added: [{ id: 1234, full_name: 'acme/eval' }],
    })

    assert.equal(store.boundInstallations[0]?.accountGithubId, 4242)
    // A payload without the id leaves it out rather than sending null over it.
    assert.equal('accountGithubId' in (store.boundInstallations[1] ?? {}), false)
  })

  it('records who installed the App, and only from installation.created', async () => {
    const { store, webhooks } = service()

    await webhooks.processEvent('delivery-created', 'installation', {
      action: 'created',
      sender: { id: 777 },
      installation,
      repository,
    })
    // On other events the sender is whoever acted (a pusher, an admin), not the installer.
    await webhooks.processEvent('delivery-perms', 'installation', {
      action: 'new_permissions_accepted',
      sender: { id: 888 },
      installation,
    })
    await webhooks.processEvent('delivery-ci', 'workflow_run', {
      action: 'completed',
      sender: { id: 999 },
      installation,
      repository,
      workflow_run: { conclusion: 'success', head_sha: 'cafe', head_branch: 'main' },
    })

    assert.equal(store.boundInstallations[0]?.installedByGithubId, 777)
    assert.equal('installedByGithubId' in (store.boundInstallations[1] ?? {}), false)
    assert.equal('installedByGithubId' in (store.boundInstallations[2] ?? {}), false)
  })

  it('binds repositories listed on an installation payload', async () => {
    const { store, webhooks } = service()

    await webhooks.processEvent('delivery-repos', 'installation', {
      action: 'created',
      installation,
      repositories: [
        { id: 1234, full_name: 'acme/eval' },
        { id: 5678, name: 'other', full_name: 'acme/other' },
      ],
    })

    assert.deepEqual(store.boundRepoIds, [1234, 5678])
    assert.equal(store.deliveries.get('delivery-repos')?.repositoryId, null)
  })

  it('does not replace a recorded default branch with a guess', async () => {
    const { store, webhooks } = service()
    const develop = { ...repository, default_branch: 'develop' }

    await webhooks.processEvent('delivery-red', 'workflow_run', {
      action: 'completed',
      installation,
      repository: develop,
      workflow_run: {
        conclusion: 'failure',
        head_sha: 'deadbeef',
        head_branch: 'develop',
        head_repository: { id: develop.id },
      },
    })
    // `installation` payloads list repositories without a default branch. Writing
    // `main` here made the heal PR for this repository target a branch it lacks.
    await webhooks.processEvent('delivery-added', 'installation_repositories', {
      action: 'added',
      installation,
      repositories_added: [{ id: develop.id, name: develop.name, full_name: develop.full_name }],
    })

    assert.deepEqual(
      store.boundRepositories.map((repo) => repo.defaultBranch),
      ['develop', null],
    )
  })

  it('upserts repositories added to an existing installation and does not start a heal', async () => {
    const { store, enqueued, webhooks } = service()

    const result = await webhooks.processEvent('delivery-added', 'installation_repositories', {
      action: 'added',
      installation,
      repositories_added: [{ id: 42, name: 'eval', full_name: 'acme/eval' }],
      repositories_removed: [],
    })

    assert.equal(result.runId, null)
    assert.deepEqual(enqueued, [])
    assert.deepEqual(store.queuedRuns, [])
    assert.deepEqual(store.boundRepoIds, [42])
    assert.equal(store.deliveries.get('delivery-added')?.eventType, 'installation_repositories')
    assert.equal(store.deliveries.get('delivery-added')?.installationId, 'installation-99')
  })

  it('does not drop a repository when it is removed from an installation', async () => {
    const { store, enqueued, webhooks } = service()

    const result = await webhooks.processEvent('delivery-removed', 'installation_repositories', {
      action: 'removed',
      installation,
      repositories_added: [],
      repositories_removed: [{ id: 42, name: 'eval', full_name: 'acme/eval' }],
    })

    assert.equal(result.runId, null)
    assert.deepEqual(enqueued, [])
    assert.deepEqual(store.boundRepoIds, [])
    assert.equal(store.deliveries.get('delivery-removed')?.eventType, 'installation_repositories')
  })
})
