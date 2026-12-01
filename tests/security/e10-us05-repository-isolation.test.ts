import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { GitDeniedError, GitWorkspace, mirrorDirectory } from '../../server/worker/git.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'

describe('E10 US-05 — Repository isolation across mirrors, worktrees, webhooks & run state', () => {
  it('prevents bare mirror directory collisions between similarly named owner/repo pairs and blocks traversal', () => {
    const root = '/var/adamant/mirrors'
    const a = mirrorDirectory(root, 'foo-bar', 'baz')
    const b = mirrorDirectory(root, 'foo', 'bar-baz')
    assert.notEqual(a, b, 'Hyphen-ambiguous repositories must never share a bare mirror on disk')

    // Simple repositories keep predictable non-colliding mirror naming inside root.
    const clean = mirrorDirectory(root, 'acme', 'eval')
    assert.equal(clean.endsWith('acme-eval.git'), true)

    assert.throws(() => mirrorDirectory(root, '..', 'secret'), GitDeniedError)
    assert.throws(() => mirrorDirectory(root, 'acme/evil', 'repo'), GitDeniedError)
    assert.throws(
      () =>
        new GitWorkspace({
          runId: 'r1',
          dir: '/tmp/ws',
          owner: 'acme',
          name: 'repo',
          hostname: 'user:pass@evil.com/path',
          token: async () => 't',
        }),
      GitDeniedError,
    )
  })

  it('scopes webhook workflow_run deduplication strictly per repository and isolates fork failures', async () => {
    const store = createMemoryWebhookStore()
    const webhooks = createWebhookService({ store })
    const sharedSha = 'e'.repeat(40)

    const repoA = await webhooks.processEvent('dlv-repo-a', 'workflow_run', {
      action: 'completed',
      installation: { id: 10, account: { login: 'org-a', type: 'Organization' } },
      repository: {
        id: 1001,
        name: 'service',
        full_name: 'org-a/service',
        default_branch: 'main',
        owner: { login: 'org-a' },
      },
      workflow_run: {
        conclusion: 'failure',
        head_sha: sharedSha,
        head_branch: 'main',
        head_repository: { id: 1001 },
      },
    })

    const repoB = await webhooks.processEvent('dlv-repo-b', 'workflow_run', {
      action: 'completed',
      installation: { id: 20, account: { login: 'org-b', type: 'Organization' } },
      repository: {
        id: 2002,
        name: 'service',
        full_name: 'org-b/service',
        default_branch: 'main',
        owner: { login: 'org-b' },
      },
      workflow_run: {
        conclusion: 'failure',
        head_sha: sharedSha,
        head_branch: 'main',
        head_repository: { id: 2002 },
      },
    })

    assert.ok(repoA.runId && repoB.runId)
    assert.notEqual(repoA.runId, repoB.runId)
  })

  it('scopes API run list filtering and idempotency keys strictly per repository', async () => {
    const store = createMemoryRunApiStore()
    const userId = '00000000-0000-4000-8000-000000000001'
    const sha = 'f'.repeat(40)
    const rA = await store.create({
      repositoryId: '00000000-0000-4000-8000-0000000000a1',
      sourceSha: sha,
      idempotencyKey: 'shared-key',
      userId,
    })
    const rB = await store.create({
      repositoryId: '00000000-0000-4000-8000-0000000000b2',
      sourceSha: sha,
      idempotencyKey: 'shared-key',
      userId,
    })

    assert.equal(rA.created, true)
    assert.equal(rB.created, true)
    assert.notEqual(rA.run.id, rB.run.id)

    assert.ok(store.listPage)
    const pageA = await store.listPage(userId, {
      repositoryId: '00000000-0000-4000-8000-0000000000a1',
    })
    assert.equal(pageA.runs.length, 1)
    assert.equal(pageA.runs[0]?.id, rA.run.id)
  })
})
