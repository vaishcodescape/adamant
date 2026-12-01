import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { describe, it } from 'node:test'
import { createGitHubClient, GitHubApiError } from '../../server/worker/github.ts'
import {
  sanitizeUntrustedExternalUrl,
  UnsafeOutboundUrlError,
  validateSafeOutboundHttpsUrl,
} from '../../server/shared/url-safety.ts'
import { createWebhookService } from '../../server/api/services/webhookService.ts'
import { createMemoryWebhookStore } from '../../server/api/services/webhookStore.ts'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

describe('E10 US-06 — SSRF and untrusted metadata boundaries', () => {
  it('blocks cloud metadata, loopback, RFC1918, integer-obfuscated, HTTP, and credentialed URLs', () => {
    for (const unsafeUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254',
      'https://metadata.google.internal',
      'https://127.0.0.1:8080',
      'https://localhost/api',
      'https://[::1]/api',
      'https://[::ffff:169.254.169.254]',
      'https://[::ffff:7f00:1]',
      'https://2130706433',
      'https://10.0.0.5',
      'https://172.16.10.2',
      'https://192.168.1.10',
      'http://api.github.com',
      'https://token:secret@api.github.com',
      'https://api.github.com?leak=1',
    ]) {
      assert.throws(
        () => validateSafeOutboundHttpsUrl(unsafeUrl, { label: 'apiBaseUrl' }),
        UnsafeOutboundUrlError,
        `Expected rejection for ${unsafeUrl}`,
      )
    }

    assert.equal(
      validateSafeOutboundHttpsUrl('https://ghe.example.com/api/v3/'),
      'https://ghe.example.com/api/v3',
    )
  })

  it('prevents createGitHubClient from sending App JWTs to unsafe apiBaseUrl targets and disables redirects on API calls', async () => {
    for (const badBase of [
      'http://169.254.169.254',
      'https://127.0.0.1',
      'https://internal.local',
    ]) {
      assert.throws(
        () =>
          createGitHubClient({ appId: '1', privateKey, apiBaseUrl: badBase }, async () => {
            throw new Error('fetch must never be invoked for disallowed base URL')
          }),
        (err: unknown) => err instanceof GitHubApiError && err.status === 400,
      )
    }

    const redirectModes: Array<{ url: string; redirect: string | undefined }> = []
    const client = createGitHubClient(
      { appId: '1', privateKey, apiBaseUrl: 'https://api.github.test' },
      async (url, init) => {
        redirectModes.push({ url, redirect: init?.redirect })
        if (url.endsWith('/access_tokens')) {
          return Response.json({
            token: 'ghs_tok',
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          })
        }
        if (url.includes('/actions/runs')) {
          return Response.json({
            workflow_runs: [{ id: 10, conclusion: 'failure' }],
          })
        }
        if (url.includes('/jobs?')) {
          return Response.json({ jobs: [{ id: 20, name: 'test', conclusion: 'failure' }] })
        }
        if (url.endsWith('/logs')) {
          return new Response('log line')
        }
        return Response.json({ commit: { sha: 'a'.repeat(40) } })
      },
    )

    await client.branchHead({ installationId: '1', owner: 'acme', name: 'repo', branch: 'main' })
    await client.failedJobLogs({
      installationId: '1',
      owner: 'acme',
      name: 'repo',
      headSha: 'a'.repeat(40),
    })

    const apiCalls = redirectModes.filter((entry) => !entry.url.endsWith('/logs'))
    const logCalls = redirectModes.filter((entry) => entry.url.endsWith('/logs'))
    assert.ok(apiCalls.every((entry) => entry.redirect === 'error'))
    assert.ok(logCalls.every((entry) => entry.redirect === 'follow'))
  })

  it('strips SSRF metadata URLs from untrusted webhook html_url fields', async () => {
    assert.equal(sanitizeUntrustedExternalUrl('https://169.254.169.254/latest'), undefined)
    assert.equal(sanitizeUntrustedExternalUrl('https://metadata.google.internal/v1'), undefined)
    assert.equal(
      sanitizeUntrustedExternalUrl('https://github.com/acme/app/actions/runs/1'),
      'https://github.com/acme/app/actions/runs/1',
    )

    const store = createMemoryWebhookStore()
    let auditPayload: Record<string, unknown> | undefined
    store.findAwaitingDeployRun = async () => 'run-1'
    store.recordAudit = async (_runId, _type, payload) => {
      auditPayload = payload
    }
    const service = createWebhookService({ store })

    await service.processEvent('dlv-ssrf-meta', 'workflow_run', {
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
        name: 'deploy',
        path: '.github/workflows/deploy.yml',
        conclusion: 'success',
        head_sha: 'a'.repeat(40),
        head_branch: 'main',
        head_repository: { id: 101 },
        html_url: 'https://169.254.169.254/computeMetadata/v1',
        created_at: new Date().toISOString(),
      },
    })

    assert.equal(auditPayload?.htmlUrl, undefined)
  })
})
