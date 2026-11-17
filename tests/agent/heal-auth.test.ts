import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { describeUnavailableReason } from '@adamant/contract'
import { readHealCatalog } from '../../server/agent/heal-models.ts'
import {
  modelEndpoint,
  openAiSource,
  readCodexSubscription,
  SubscriptionExpiredError,
  SubscriptionSignedOutError,
} from '../../server/agent/providers/adapters/codex-endpoint.ts'
import {
  classifyProviderError,
  createMemoryLimitStore,
  ProviderLimitError,
  ProviderUnavailableError,
} from '../../server/agent/providers/limits.ts'
import { providerReach } from '../../server/agent/providers/reach.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'

function jwt(exp: number): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ exp })}.`
}

function homeWith(auth: unknown, config?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'adamant-heal-auth-'))
  writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(auth))
  if (config !== undefined) writeFileSync(path.join(dir, 'config.toml'), config)
  return dir
}

describe('heal authentication architecture', () => {
  it('1. interactive healing uses authenticated local Codex subscription without OPENAI_API_KEY', () => {
    const dir = homeWith({
      auth_mode: 'chatgpt',
      tokens: { access_token: jwt(4_000_000_000), account_id: 'acct-local' },
    })
    try {
      // Env has no OPENAI_API_KEY or NEON_AI_GATEWAY_TOKEN
      const env: NodeJS.ProcessEnv = { CODEX_HOME: dir }
      const subscription = readCodexSubscription(env, 1_700_000_000_000)
      assert.ok(subscription)
      assert.equal(subscription.baseURL, 'https://chatgpt.com/backend-api/codex')
      assert.equal(subscription.defaultHeaders?.['ChatGPT-Account-Id'], 'acct-local')
      assert.equal(subscription.stream, true)

      // modelEndpoint resolves directly to subscription without needing OPENAI_API_KEY
      const endpoint = modelEndpoint(undefined, env)
      assert.equal(endpoint.baseURL, 'https://chatgpt.com/backend-api/codex')
      assert.equal(endpoint.defaultHeaders?.['ChatGPT-Account-Id'], 'acct-local')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('2. no subscription token or credentials are transmitted in catalog / API payloads', async () => {
    const secretToken = jwt(4_000_000_000)
    const dir = homeWith({
      auth_mode: 'chatgpt',
      tokens: { access_token: secretToken, account_id: 'acct-sensitive-123' },
    })
    try {
      const catalog = await readHealCatalog({ CODEX_HOME: dir }, { find: () => null })
      const json = JSON.stringify(catalog)

      // The catalog must never contain raw tokens, JWT strings or account IDs
      assert.ok(!json.includes(secretToken), 'JWT access token must never leak into catalog')
      assert.ok(!json.includes('acct-sensitive-123'), 'Account ID must not leak into catalog')

      const codexEntry = catalog.find((c) => c.provider === 'codex')
      assert.ok(codexEntry?.available)
      assert.equal(codexEntry?.transport, 'api')
      assert.equal(codexEntry?.via, 'Codex login')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('3. remote webhook healing uses server-managed credentials (NEON_AI_GATEWAY_TOKEN or OPENAI_API_KEY)', () => {
    const emptyHome = mkdtempSync(path.join(tmpdir(), 'adamant-empty-'))
    try {
      // Server worker with OPENAI_API_KEY
      const serverEnv: NodeJS.ProcessEnv = {
        CODEX_HOME: emptyHome,
        OPENAI_API_KEY: 'sk-server-managed-key',
      }
      const source = openAiSource(serverEnv)
      assert.ok(source.source)
      assert.equal(source.source.via, 'OPENAI_API_KEY')
      assert.equal(source.source.endpoint.apiKey, 'sk-server-managed-key')

      // Server worker with Neon Gateway
      const neonEnv: NodeJS.ProcessEnv = {
        CODEX_HOME: emptyHome,
        NEON_AI_GATEWAY_TOKEN: 'neon-gw-token',
        NEON_AI_GATEWAY_BASE_URL: 'https://gateway.neon.tech',
      }
      const neonSource = openAiSource(neonEnv)
      assert.ok(neonSource.source)
      assert.equal(neonSource.source.via, 'Neon AI gateway')
      assert.equal(neonSource.source.endpoint.apiKey, 'neon-gw-token')
      assert.equal(neonSource.source.endpoint.baseURL, 'https://gateway.neon.tech/v1')
    } finally {
      rmSync(emptyHome, { recursive: true, force: true })
    }
  })

  it('4. missing VPS credentials produce worker_unconfigured without asking for API key', async () => {
    const emptyHome = mkdtempSync(path.join(tmpdir(), 'adamant-vps-empty-'))
    try {
      const vpsEnv: NodeJS.ProcessEnv = { CODEX_HOME: emptyHome }
      const reach = providerReach('codex', vpsEnv, () => null)
      assert.equal(reach.transport, null)
      assert.equal(reach.reasonCode, 'worker_unconfigured')
      // Does not ask the user to enter OPENAI_API_KEY
      assert.ok(!reach.reason.includes('set OPENAI_API_KEY'))

      const [codex] = await readHealCatalog(vpsEnv, { find: () => null })
      assert.equal(codex?.available, false)
      assert.equal(codex?.reasonCode, 'worker_unconfigured')
      assert.equal(describeUnavailableReason(codex, 'codex'), 'Worker has no provider configured')
    } finally {
      rmSync(emptyHome, { recursive: true, force: true })
    }
  })

  it('5. missing local CLI authentication produces signed_out', async () => {
    const signedOutHome = homeWith({ auth_mode: 'apikey' })
    try {
      const env: NodeJS.ProcessEnv = { CODEX_HOME: signedOutHome }
      assert.throws(() => readCodexSubscription(env), SubscriptionSignedOutError)

      const reach = providerReach('codex', env, () => null)
      assert.equal(reach.transport, null)
      assert.equal(reach.reasonCode, 'signed_out')

      const [codex] = await readHealCatalog(env, { find: () => null })
      assert.equal(codex?.available, false)
      assert.equal(codex?.reasonCode, 'signed_out')
      assert.equal(describeUnavailableReason(codex, 'codex'), 'Sign in with the Codex CLI')
    } finally {
      rmSync(signedOutHome, { recursive: true, force: true })
    }
  })

  it('6. expired subscription produces subscription_expired', async () => {
    const expiredHome = homeWith({
      auth_mode: 'chatgpt',
      tokens: { access_token: jwt(1_000), account_id: 'acct-1' },
    })
    try {
      const env: NodeJS.ProcessEnv = { CODEX_HOME: expiredHome }
      assert.throws(() => readCodexSubscription(env, 1_700_000_000_000), SubscriptionExpiredError)

      const reach = providerReach('codex', env, () => null)
      assert.equal(reach.transport, null)
      assert.equal(reach.reasonCode, 'subscription_expired')

      const [codex] = await readHealCatalog(env, { find: () => null })
      assert.equal(codex?.available, false)
      assert.equal(codex?.reasonCode, 'subscription_expired')
      assert.equal(describeUnavailableReason(codex, 'codex'), 'Subscription expired')
    } finally {
      rmSync(expiredHome, { recursive: true, force: true })
    }
  })

  it('7. invalid API key is distinguished from missing subscription (invalid_key)', () => {
    const error401 = new Error('HTTP 401: Incorrect API key provided: sk-invalid-key')
    const classified = classifyProviderError('codex', error401)
    assert.ok(classified instanceof ProviderUnavailableError)
    assert.equal(classified.reasonCode, 'invalid_key')
    assert.equal(
      describeUnavailableReason({ reasonCode: classified.reasonCode }, 'codex'),
      'Invalid API key',
    )

    const authError = new Error('Unauthorized: Authentication required')
    const authClassified = classifyProviderError('codex', authError)
    assert.ok(authClassified instanceof ProviderUnavailableError)
    assert.equal(authClassified.reasonCode, 'signed_out')
  })

  it('8. provider rate limits produce rate_limited without misclassification', async () => {
    const rateLimitError = new Error('Rate limit reached for model gpt-6')
    const classified = classifyProviderError('codex', rateLimitError)
    assert.ok(classified instanceof ProviderLimitError)

    const limits = createMemoryLimitStore()
    const now = new Date()
    const until = new Date(now.getTime() + 60_000)
    await limits.record('codex', until, 'Rate limit reached')

    const catalog = await readHealCatalog(
      { CODEX_HOME: '/nonexistent' },
      { limits, now, find: () => null },
    )
    const codex = catalog.find((c) => c.provider === 'codex')
    assert.equal(codex?.reasonCode, 'rate_limited')
    assert.equal(describeUnavailableReason(codex, 'codex'), 'Rate limited')
  })

  it('9. no credentials or sensitive tokens appear in audit events or logs', async () => {
    const recorder = createMemoryRecorder()
    const secretKey = 'sk-super-secret-key-12345'
    const secretToken = jwt(4_000_000_000)

    // Audit an event with secrets in both secret-keyed fields and free text
    await recorder.audit('run.provider_unavailable', {
      provider: 'codex',
      apiKey: secretKey,
      accessToken: secretToken,
      reason: `Failed with Bearer ${secretToken} and key ${secretKey}`,
    })

    for (const audit of recorder.audits) {
      const eventJson = JSON.stringify(audit)
      assert.ok(!eventJson.includes(secretKey), 'Secrets must be redacted from audit events')
      assert.ok(!eventJson.includes(secretToken), 'JWT tokens must be redacted from audit events')
    }
  })

  it('11. a missing CLI is not_installed and keeps the install guidance', () => {
    const reach = providerReach('claude', {}, () => null)
    assert.equal(reach.transport, null)
    assert.equal(reach.reasonCode, 'not_installed')
    assert.ok(reach.reason.length > 0)
    assert.equal(describeUnavailableReason(reach, 'claude'), reach.reason)
  })

  it('12. expiry words alone are not read as the provider signing out', () => {
    // A heal can hit someone else's expired token; without an auth signal it is not the model's.
    assert.equal(classifyProviderError('codex', new Error('GitHub: token expired')), null)
    assert.equal(classifyProviderError('codex', new Error('session expired, retrying')), null)

    const lapsed = classifyProviderError('codex', new Error('Your subscription expired.'))
    assert.ok(lapsed instanceof ProviderUnavailableError)
    assert.equal(lapsed.reasonCode, 'subscription_expired')

    const unauthorised = Object.assign(new Error('token expired'), { status: 401 })
    const classified = classifyProviderError('codex', unauthorised)
    assert.ok(classified instanceof ProviderUnavailableError)
    assert.equal(classified.reasonCode, 'subscription_expired')
  })

  it('10. describeUnavailableReason formats every reason code accurately', () => {
    assert.equal(
      describeUnavailableReason({ reasonCode: 'signed_out' }, 'codex'),
      'Sign in with the Codex CLI',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'signed_out' }, 'claude'),
      'Sign in with the Claude CLI',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'subscription_expired' }, 'codex'),
      'Subscription expired',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'not_installed' }, 'cursor'),
      'CLI not installed',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'worker_unconfigured' }, 'codex'),
      'Worker has no provider configured',
    )
    assert.equal(
      describeUnavailableReason({ reasonCode: 'invalid_key' }, 'codex'),
      'Invalid API key',
    )
    assert.equal(describeUnavailableReason({ reasonCode: 'rate_limited' }, 'codex'), 'Rate limited')
    assert.equal(
      describeUnavailableReason({ reason: 'Custom fallback' }, 'codex'),
      'Custom fallback',
    )
    assert.equal(describeUnavailableReason(undefined, 'codex'), 'Not available')
  })
})
