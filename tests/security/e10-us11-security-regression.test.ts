import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync } from 'node:crypto'
import { describe, it } from 'node:test'
import { Hono } from 'hono'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import { auditInstallationPermissions } from '../../server/worker/doctor.ts'
import { createGitHubClient } from '../../server/worker/github.ts'
import { mirrorDirectory } from '../../server/worker/git.ts'
import { DockerSandbox } from '../../server/sandbox/docker-sandbox.ts'
import { isSensitiveRepositoryFile } from '../../server/agent/sensitive-paths.ts'
import { validateBoundedPatch } from '../../server/security/bounded-patch-policy.ts'
import { redactText } from '../../server/shared/redact.ts'
import { validateSafeOutboundHttpsUrl } from '../../server/shared/url-safety.ts'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

describe('E10 US-11 — Cross-boundary security regression harness', () => {
  it('enforces defense-in-depth across App permissions, webhooks, tokens, SSRF, isolation, privacy, redaction, policy & sandbox', async () => {
    // 1. Permission least-privilege baseline
    assert.equal(
      auditInstallationPermissions({
        contents: 'write',
        pull_requests: 'write',
        actions: 'read',
        metadata: 'read',
      }).compliant,
      true,
    )
    assert.equal(
      auditInstallationPermissions({
        contents: 'write',
        pull_requests: 'write',
        actions: 'read',
        administration: 'write',
      }).compliant,
      false,
    )

    // 2. Scoped GitHub client refuses SSRF/metadata base URLs and supports scoped eviction
    assert.throws(() => validateSafeOutboundHttpsUrl('http://169.254.169.254'))
    let tokenCounter = 0
    const gh = createGitHubClient(
      { appId: '10', privateKey, apiBaseUrl: 'https://api.github.test' },
      async (url, init) => {
        if (url.endsWith('/access_tokens')) {
          tokenCounter += 1
          return Response.json({
            token: `ghs_reg_${tokenCounter}`,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          })
        }
        const auth = String((init?.headers as Record<string, string>)?.authorization ?? '')
        if (auth === 'Bearer ghs_reg_1') {
          return new Response('revoked', { status: 401 })
        }
        return Response.json({ commit: { sha: '1'.repeat(40) } })
      },
    )
    await assert.rejects(() =>
      gh.branchHead({
        installationId: '77',
        owner: 'acme',
        name: 'app',
        branch: 'main',
      }),
    )
    const refreshedSha = await gh.branchHead({
      installationId: '77',
      owner: 'acme',
      name: 'app',
      branch: 'main',
    })
    assert.equal(refreshedSha, '1'.repeat(40))
    assert.equal(tokenCounter, 2)

    // 3. Mirror isolation + sensitive file exclusion + bounded patch policy
    assert.notEqual(
      mirrorDirectory('/tmp/mirrors', 'org-a', 'repo'),
      mirrorDirectory('/tmp/mirrors', 'org', 'a-repo'),
    )
    assert.equal(isSensitiveRepositoryFile('.env.production'), true)
    const policyOk = validateBoundedPatch(
      'diff --git a/src/fix.ts b/src/fix.ts\n--- a/src/fix.ts\n+++ b/src/fix.ts\n@@ -1 +1 @@\n-bad\n+good\n',
    )
    assert.equal(policyOk.valid, true)
    const policyBlocked = validateBoundedPatch(
      'diff --git a/tests/unit.test.ts b/tests/unit.test.ts\n--- a/tests/unit.test.ts\n+++ b/tests/unit.test.ts\n@@ -1 +1 @@\n-bad\n+good\n',
    )
    assert.equal(policyBlocked.valid, false)

    // 4. Secret redaction across text outputs
    assert.equal(
      redactText('url https://u:pass@github.com/a/b and sk-ant-secretkeyvalue_123').includes(
        'pass',
      ),
      false,
    )

    // 5. Docker sandbox fails closed on host network and root user
    const sandbox = new DockerSandbox()
    assert.equal(
      (await sandbox.run({ workspacePath: process.cwd(), command: 'true', network: 'host' }))
        .reason,
      'INVALID_ARGUMENT',
    )
    assert.equal(
      (await sandbox.run({ workspacePath: process.cwd(), command: 'true', user: '0:0' })).reason,
      'INVALID_ARGUMENT',
    )

    // 6. Webhook HMAC signature + cross-tenant API authorization isolation
    const prevSecret = process.env.GITHUB_WEBHOOK_SECRET
    process.env.GITHUB_WEBHOOK_SECRET = 'e10-us11-secret'
    try {
      const wStore = createMemoryWebhookStore()
      const webhookRoute = createGithubWebhookRoute(createWebhookService({ store: wStore }))
      const body = JSON.stringify({ zen: 'ok' })
      const sig = `sha256=${createHmac('sha256', 'e10-us11-secret').update(body).digest('hex')}`
      const okHook = await webhookRoute.request('/', {
        method: 'POST',
        body,
        headers: {
          'x-github-delivery': 'dlv-reg-1',
          'x-github-event': 'ping',
          'x-hub-signature-256': sig,
        },
      })
      assert.equal(okHook.status, 202)
    } finally {
      if (prevSecret === undefined) delete process.env.GITHUB_WEBHOOK_SECRET
      else process.env.GITHUB_WEBHOOK_SECRET = prevSecret
    }

    const rStore = createMemoryRunApiStore()
    const u1 = '00000000-0000-4000-8000-000000000011'
    const u2 = '00000000-0000-4000-8000-000000000022'
    const auth = createAuthMiddleware({
      authenticate: async (tok) =>
        tok === 't1'
          ? { sessionId: 's1', userId: u1 }
          : tok === 't2'
            ? { sessionId: 's2', userId: u2 }
            : null,
    })
    const app = new Hono()
    app.route('/runs', createRunsRoute(rStore, auth))
    const created = await app.request('/runs', {
      method: 'POST',
      headers: { ADAMANT_SESSION: 't1', 'idempotency-key': 'reg-1' },
      body: JSON.stringify({
        repositoryId: '00000000-0000-4000-8000-0000000000a1',
        sourceSha: 'a'.repeat(40),
      }),
    })
    assert.equal(created.status, 202)
    const { run } = (await created.json()) as { run: { id: string } }
    assert.equal(
      (await app.request(`/runs/${run.id}`, { headers: { ADAMANT_SESSION: 't2' } })).status,
      404,
    )
  })
})
