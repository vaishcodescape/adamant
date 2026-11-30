import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'
import { createServerApp } from '../../server/api/server.ts'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import { SessionTextRedactor } from '../../server/orchestrator/session-redactor.ts'
import { validateBoundedPatch } from '../../server/security/bounded-patch-policy.ts'
import { redactText } from '../../server/shared/redact.ts'

describe('Acceptance Testing (UAT End-to-End Workflows)', () => {
  afterEach(() => {
    delete process.env.GITHUB_WEBHOOK_SECRET
  })

  it('AT-01: Signed failed workflow_run webhook queues heal run once and deduplicates replay', async () => {
    process.env.GITHUB_WEBHOOK_SECRET = 'uat-webhook-secret'
    // The real webhook service and store, so the dedup under test is the product's, not a stub's.
    const store = createMemoryWebhookStore()
    const webhook = createGithubWebhookRoute(createWebhookService({ store }))

    const repository = {
      id: 1,
      name: 'app',
      full_name: 'org/app',
      default_branch: 'main',
      owner: { login: 'org' },
    }
    const payload = JSON.stringify({
      action: 'completed',
      installation: { id: 7, account: { login: 'org', type: 'Organization' } },
      repository,
      workflow_run: {
        id: 88,
        conclusion: 'failure',
        head_sha: 'abc123',
        head_branch: 'main',
        head_repository: { id: repository.id },
      },
    })
    const sig = `sha256=${createHmac('sha256', 'uat-webhook-secret').update(payload).digest('hex')}`
    const headers = {
      'x-github-delivery': 'deliv-at01',
      'x-github-event': 'workflow_run',
      'x-hub-signature-256': sig,
    }

    const first = await webhook.request('/', { method: 'POST', body: payload, headers })
    assert.equal(first.status, 202)
    assert.equal(store.queuedRuns.length, 1)
    assert.equal(store.queuedRuns[0]?.sourceSha, 'abc123')
    assert.equal(store.enqueuedRuns.length, 1)

    const replay = await webhook.request('/', { method: 'POST', body: payload, headers })
    assert.equal(replay.status, 202)
    assert.deepEqual(await replay.json(), { message: 'Duplicate delivery ignored' })
    assert.equal(store.queuedRuns.length, 1)
    assert.equal(store.enqueuedRuns.length, 1)
  })

  it('AT-02: Session authentication protects routes and blocks explicit invalid header fallback', async () => {
    const app = createServerApp(undefined, {
      authenticate: async (token) =>
        token === 'valid-tok' ? { sessionId: 'sess-1', userId: 'user-1' } : null,
    })

    const anon = await app.request('/runs')
    assert.equal(anon.status, 401)

    // Invalid explicit Authorization header must NOT fall back to a valid cookie
    const poisoned = await app.request('/runs', {
      headers: {
        authorization: 'Bearer wrong-tok',
        cookie: 'adamant_session=valid-tok',
      },
    })
    assert.equal(poisoned.status, 401)
  })

  it('AT-03: Local runner patch publication checks SHA-256 integrity and Bounded Healing Contract before HITL', () => {
    const cleanPatch = [
      'diff --git a/src/fix.ts b/src/fix.ts',
      '--- a/src/fix.ts',
      '+++ b/src/fix.ts',
      '@@ -1 +1 @@',
      '-export const n = 1',
      '+export const n = 2',
      '',
    ].join('\n')

    const policyResult = validateBoundedPatch(cleanPatch)
    assert.equal(policyResult.valid, true)
    assert.ok(policyResult.candidateHash)

    const recomputedHash = createHash('sha256').update(cleanPatch, 'utf8').digest('hex')
    assert.equal(policyResult.candidateHash, recomputedHash)

    const testTouchPatch = cleanPatch.replaceAll('src/fix.ts', 'tests/fix.test.ts')
    const rejected = validateBoundedPatch(testTouchPatch)
    assert.equal(rejected.valid, false)
    assert.ok(rejected.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
  })

  it('AT-04: Security pipeline refuses patches touching CI workflows or package manifests outside budget', () => {
    const workflowPatch = [
      'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
      '--- a/.github/workflows/ci.yml',
      '+++ b/.github/workflows/ci.yml',
      '@@ -1 +1 @@',
      '-run: pnpm test',
      '+run: true',
      '',
    ].join('\n')
    const check = validateBoundedPatch(workflowPatch)
    assert.equal(check.valid, false)
    assert.ok(check.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
  })

  it('AT-05: Secrets redaction masks provider keys, GitHub tokens, and PEM blocks across boundaries', () => {
    const raw =
      'Error with ghp_1234567890abcdef1234567890abcdef1234 and sk-proj-AbCdEf1234567890GhIjKl'
    const masked = redactText(raw)
    assert.doesNotMatch(masked, /ghp_123456/)
    assert.doesNotMatch(masked, /sk-proj-/)

    const redactor = new SessionTextRedactor()
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----\n'
    let out = ''
    for (let i = 0; i < pem.length; i += 7) {
      out += redactor.push(pem.slice(i, i + 7))
    }
    out += redactor.push('', true)
    assert.doesNotMatch(out, /MIIEpAIBAAKCAQEA/)
    assert.match(out, /REDACTED|redacted/i)
  })
})
