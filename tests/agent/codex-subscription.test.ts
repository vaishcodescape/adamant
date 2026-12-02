import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { codexModelId } from '../../server/agent/providers/adapters/codex.ts'
import {
  modelEndpoint,
  readCodexSubscription,
  readSyncedCodexLogin,
} from '../../server/agent/providers/adapters/codex-endpoint.ts'

function jwt(exp: number): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ exp })}.`
}

function homeWith(auth: unknown, config?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'adamant-codex-'))
  writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(auth))
  if (config !== undefined) writeFileSync(path.join(dir, 'config.toml'), config)
  return dir
}

describe('Codex CLI login', () => {
  it('reads the ChatGPT subscription and the model the CLI is set to', () => {
    const dir = homeWith(
      {
        auth_mode: 'chatgpt',
        tokens: { access_token: jwt(4_000_000_000), account_id: 'acct-1' },
      },
      'model = "gpt-6.1-sol"\n[projects]\nmodel = "other"\n',
    )
    try {
      const login = readCodexSubscription({ CODEX_HOME: dir }, 1_700_000_000_000)
      assert.equal(login?.baseURL, 'https://chatgpt.com/backend-api/codex')
      assert.equal(login?.stream, true)
      assert.equal(login?.defaultHeaders?.['ChatGPT-Account-Id'], 'acct-1')
      assert.equal(login?.model, 'gpt-6.1-sol')
      assert.equal(login?.apiKey.split('.').length, 3)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is absent when the CLI has no auth file', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'adamant-codex-'))
    try {
      assert.equal(readCodexSubscription({ CODEX_HOME: dir }), undefined)
      assert.throws(
        () => modelEndpoint(undefined, { CODEX_HOME: dir }),
        /Sign in with the Codex CLI on this machine/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses an expired login instead of sending it', () => {
    const dir = homeWith({
      auth_mode: 'chatgpt',
      tokens: { access_token: jwt(1_000), account_id: 'acct-1' },
    })
    try {
      assert.throws(
        () => readCodexSubscription({ CODEX_HOME: dir }, 1_700_000_000_000),
        /Codex subscription expired/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prefers the device login over an API key in the environment', () => {
    const dir = homeWith({
      auth_mode: 'chatgpt',
      tokens: { access_token: jwt(4_000_000_000), account_id: 'acct-1' },
    })
    try {
      const endpoint = modelEndpoint(undefined, {
        CODEX_HOME: dir,
        OPENAI_API_KEY: 'sk-test',
      })
      assert.equal(endpoint.baseURL, 'https://chatgpt.com/backend-api/codex')
      assert.notEqual(endpoint.apiKey, 'sk-test')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses OPENAI_API_KEY when the Codex login is expired or not ChatGPT', () => {
    const expired = homeWith({
      auth_mode: 'chatgpt',
      tokens: { access_token: jwt(1), account_id: 'acct-1' },
    })
    const apiKeyLogin = homeWith({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-cli' })
    try {
      for (const dir of [expired, apiKeyLogin]) {
        const endpoint = modelEndpoint(undefined, { CODEX_HOME: dir, OPENAI_API_KEY: 'sk-env' })
        assert.equal(endpoint.apiKey, 'sk-env')
      }
      // With nothing else configured, the login's own reason is what the person sees.
      assert.throws(() => modelEndpoint(undefined, { CODEX_HOME: expired }), /expired/)
    } finally {
      rmSync(expired, { recursive: true, force: true })
      rmSync(apiKeyLogin, { recursive: true, force: true })
    }
  })

  it('asks ChatGPT for the account model, never the API name gpt-6', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'adamant-codex-'))
    const token = jwt(4_000_000_000)
    const now = 1_700_000_000_000
    writeFileSync(
      path.join(dir, 'models_cache.json'),
      JSON.stringify({
        models: [
          { slug: 'gpt-6-sol', visibility: 'list', priority: 5, supported_in_api: true },
          { slug: 'gpt-reserve', visibility: 'hide', priority: 0, supported_in_api: true },
          { slug: 'gpt-6.2-sol', visibility: 'list', priority: 1, supported_in_api: true },
          { slug: 'gpt-6', visibility: 'list', priority: 0, supported_in_api: true },
        ],
      }),
    )
    try {
      const cached = readSyncedCodexLogin(
        {
          ADAMANT_CODEX_ACCESS_TOKEN: token,
          ADAMANT_CODEX_ACCOUNT_ID: 'acct-1',
          CODEX_HOME: dir,
          OPENAI_MODEL: 'gpt-6',
        },
        now,
      )
      assert.ok(cached)
      assert.equal(cached.model, 'gpt-6.2-sol')
      assert.equal(codexModelId('gpt-6', cached), 'gpt-6.2-sol')
      assert.equal(codexModelId(undefined, cached), 'gpt-6.2-sol')
      assert.equal(codexModelId('gpt-6.1-sol', cached), 'gpt-6.1-sol')

      const named = readSyncedCodexLogin(
        {
          ADAMANT_CODEX_ACCESS_TOKEN: token,
          ADAMANT_CODEX_ACCOUNT_ID: 'acct-1',
          ADAMANT_CODEX_MODEL: 'gpt-6.1-terra',
          CODEX_HOME: dir,
        },
        now,
      )
      assert.ok(named)
      assert.equal(named.model, 'gpt-6.1-terra')
      assert.equal(codexModelId('gpt-6', named), 'gpt-6.1-terra')

      const empty = mkdtempSync(path.join(tmpdir(), 'adamant-codex-'))
      try {
        const tokenOnly = readSyncedCodexLogin(
          {
            ADAMANT_CODEX_ACCESS_TOKEN: token,
            ADAMANT_CODEX_ACCOUNT_ID: 'acct-1',
            CODEX_HOME: empty,
          },
          now,
        )
        assert.ok(tokenOnly)
        assert.equal(tokenOnly.model, undefined)
        assert.equal(codexModelId('gpt-6', tokenOnly), 'gpt-6.2-sol')
        assert.equal(codexModelId(undefined, {}), 'gpt-6')
        assert.equal(codexModelId('gpt-6', {}), 'gpt-6')
      } finally {
        rmSync(empty, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
