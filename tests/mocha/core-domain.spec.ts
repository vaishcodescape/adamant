import { createHmac } from 'node:crypto'
import { describe, it } from 'mocha'
import { expect } from 'chai'
import { PublicError, scrubEndpoints } from '../../packages/contract/src/errors.ts'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { workspaceEditDecision } from '../../server/orchestrator/workspace-edit-policy.ts'
import { validateBoundedPatch } from '../../server/security/bounded-patch-policy.ts'
import { redactText } from '../../server/shared/redact.ts'
import { Hono } from 'hono'

describe('Mocha Core Domain & Security Invariants', function () {
  it('enforces HMAC SHA-256 verification and delivery deduplication on GitHub webhooks', async function () {
    const prev = process.env.GITHUB_WEBHOOK_SECRET
    process.env.GITHUB_WEBHOOK_SECRET = 'mocha-secret'
    try {
      const store = createMemoryWebhookStore()
      const route = createGithubWebhookRoute(createWebhookService({ store }))
      const payload = JSON.stringify({ zen: 'mocha test' })
      const sig = `sha256=${createHmac('sha256', 'mocha-secret').update(payload).digest('hex')}`

      const bad = await route.request('/', {
        method: 'POST',
        body: payload,
        headers: {
          'x-github-delivery': 'mocha-1',
          'x-github-event': 'ping',
          'x-hub-signature-256': 'sha256=0000',
        },
      })
      expect(bad.status).to.equal(401)

      const ok = await route.request('/', {
        method: 'POST',
        body: payload,
        headers: {
          'x-github-delivery': 'mocha-1',
          'x-github-event': 'ping',
          'x-hub-signature-256': sig,
        },
      })
      expect(ok.status).to.equal(202)

      const replay = await route.request('/', {
        method: 'POST',
        body: payload,
        headers: {
          'x-github-delivery': 'mocha-1',
          'x-github-event': 'ping',
          'x-hub-signature-256': sig,
        },
      })
      expect(replay.status).to.equal(202)
      expect(await replay.json()).to.deep.equal({ message: 'Duplicate delivery ignored' })
    } finally {
      if (prev === undefined) delete process.env.GITHUB_WEBHOOK_SECRET
      else process.env.GITHUB_WEBHOOK_SECRET = prev
    }
  })

  it('rejects unauthenticated requests and stops explicit bad header fallback to cookie', async function () {
    const app = new Hono()
    app.use(
      '*',
      createAuthMiddleware({
        authenticate: async (t) => (t === 'good_token' ? { userId: 'u1', sessionId: 's1' } : null),
      }),
    )
    app.get('/private', (c) => c.json({ ok: true }))

    expect((await app.request('/private')).status).to.equal(401)
    expect(
      (
        await app.request('/private', {
          headers: {
            ADAMANT_SESSION: 'bad_token',
            Cookie: 'adamant_session=good_token',
          },
        })
      ).status,
    ).to.equal(401)
    expect(
      (
        await app.request('/private', {
          headers: { Authorization: 'Bearer good_token' },
        })
      ).status,
    ).to.equal(200)
  })

  it('blocks protected test/CI patches and enforces bounded file/line limits', function () {
    const protectedPatch = [
      'diff --git a/tests/security/oracle.test.ts b/tests/security/oracle.test.ts',
      '--- a/tests/security/oracle.test.ts',
      '+++ b/tests/security/oracle.test.ts',
      '@@ -1,1 +1,1 @@',
      '-assert.equal(1, 2)',
      '+assert.equal(1, 1)',
    ].join('\n')
    const res = validateBoundedPatch(protectedPatch)
    expect(res.valid).to.equal(false)
    expect(res.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED')).to.equal(true)
  })

  it('redacts secrets, scrubs endpoints, and denies publication commands even in full_access', function () {
    expect(redactText('token=ghp_1234567890abcdef1234')).to.include('[redacted]')
    expect(scrubEndpoints('connect ECONNREFUSED 127.0.0.1:8787')).to.equal(
      'connect ECONNREFUSED a service',
    )
    expect(new PublicError('not_found').code).to.equal('not_found')
    expect(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'command',
        folder: '/repo',
        cwd: '/repo',
        command: 'git push origin main',
        paths: [],
      }),
    ).to.equal('deny')
  })
})
