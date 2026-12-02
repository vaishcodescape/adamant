// White-box tests for provider accounts (apps/desktop/src/main/provider-profiles.ts) through the
// API-key paths (Cursor, OpenRouter) and the model lists. No CLI is started: the Claude and Codex
// homes point at empty temp folders, and every network call goes to a mocked fetch that answers
// only Cursor's and OpenRouter's key and model endpoints.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, it, mock } from 'node:test'
import type * as ProviderProfiles from '../../../apps/desktop/src/main/provider-profiles.ts'
import { installElectronMock, resetElectronMock } from '../../helpers/electron-mock.ts'

installElectronMock()

const scratch = mkdtempSync(join(tmpdir(), 'adamant-providers-'))
const userData = join(scratch, 'user-data')
const codexHome = join(scratch, 'codex-home')
const claudeHome = join(scratch, 'claude-home')
const state = resetElectronMock({ userDataDir: userData })
const saved = {
  CODEX_HOME: process.env.CODEX_HOME,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
}

/** The value, failing the test when it is missing. */
function must<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined, 'expected a value')
  return value
}

const CURSOR_KEY = 'key_cursor_0123456789abcdef'
const OPENROUTER_KEY = 'sk-or-v1-0123456789abcdef'
const cursorReplies: Array<() => Response> = []
const seen: string[] = []

let profiles: typeof ProviderProfiles

before(async () => {
  mkdirSync(codexHome, { recursive: true })
  mkdirSync(claudeHome, { recursive: true })
  process.env.CODEX_HOME = codexHome
  process.env.CLAUDE_CONFIG_DIR = claudeHome
  delete process.env.OPENROUTER_API_KEY
  mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = String(input)
    seen.push(url)
    const auth = new Headers(init.headers).get('Authorization') ?? ''
    if (url === 'https://api.cursor.com/v0/me') {
      const reply = cursorReplies.shift()
      if (reply) return reply()
      return auth === `Basic ${Buffer.from(`${CURSOR_KEY}:`).toString('base64')}`
        ? Response.json({ userEmail: 'dev@example.com' })
        : new Response(null, { status: 401 })
    }
    if (url === 'https://openrouter.ai/api/v1/key') {
      return auth === `Bearer ${OPENROUTER_KEY}`
        ? Response.json({ data: { usage: 0, limit: null, limit_remaining: null } })
        : new Response(null, { status: 401 })
    }
    if (url.startsWith('https://openrouter.ai/api/v1/models')) {
      return Response.json({
        data: [
          {
            id: 'acme/tool-model',
            name: 'Tool model',
            supported_parameters: ['tools', 'reasoning'],
          },
          { id: 'acme/chat-only', name: 'Chat only', supported_parameters: [] },
        ],
      })
    }
    // The Adamant API (account sync) is not part of these tests.
    throw new TypeError('offline in tests')
  })
  mock.method(console, 'warn', () => {})
  mock.method(console, 'error', () => {})
  profiles = await import('../../../apps/desktop/src/main/provider-profiles.ts')
})

after(() => {
  profiles.stopProviderSignIns()
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  rmSync(scratch, { recursive: true, force: true })
})

beforeEach(() => {
  state.safeStorageAvailable = true
  cursorReplies.length = 0
})

const managed = (
  snapshot: { profiles: readonly { id: string | null; providerId: string }[] },
  providerId: string,
) => snapshot.profiles.filter((profile) => profile.id !== null && profile.providerId === providerId)

/** The id of the provider's most recently added account in a snapshot. */
const newestId = (
  snapshot: { profiles: readonly { id: string | null; providerId: string }[] },
  providerId: string,
): string => must(must(managed(snapshot, providerId).at(-1)).id)

describe('provider accounts: Cursor API key', () => {
  it('adds a Cursor account switched off until its key is checked', async () => {
    const snapshot = await profiles.addProviderProfile('cursor', '  Work   laptop ')
    const [account] = managed(snapshot, 'cursor') as Array<Record<string, unknown>>
    assert.equal(account?.label, 'Work laptop')
    assert.equal(account?.enabled, false)
    assert.equal(account?.auth, 'api-key')
    assert.equal(account?.signedIn, false)
    assert.equal(snapshot.selected.cursor, null, 'an account that is off is never chosen')
    const stored = JSON.parse(readFileSync(join(userData, 'provider-profiles.json'), 'utf8'))
    assert.equal(stored.profiles.length, 1)
  })

  it('refuses a key Cursor rejects, and one it cannot check', async () => {
    const id = newestId(await profiles.addProviderProfile('cursor', 'Spare'), 'cursor')
    await assert.rejects(
      profiles.setProviderApiKey(id, 'key_wrong_0123456789abcdef'),
      /did not accept/,
    )
    cursorReplies.push(() => new Response(null, { status: 503 }))
    await assert.rejects(profiles.setProviderApiKey(id, CURSOR_KEY), /could not be reached/)
    await assert.rejects(profiles.setProviderApiKey(id, 'short'), /API key/)
    await profiles.removeProviderProfile(id)
  })

  it('keeps an accepted key encrypted and turns the account on', async () => {
    const [account] = managed(
      await profiles
        .listProviderModels('claude', null)
        .then(() => profiles.addProviderProfile('cursor', 'Second')),
      'cursor',
    )
    const first = must(must(account).id)
    const snapshot = await profiles.setProviderApiKey(first, CURSOR_KEY)
    const updated = snapshot.profiles.find((profile) => profile.id === first)
    assert.equal(updated?.enabled, true)
    assert.equal(updated?.signedIn, true)
    assert.deepEqual(updated?.identity, {
      email: 'dev@example.com',
      plan: null,
      organization: null,
    })
    assert.equal(snapshot.selected.cursor, first)
    const secrets = readFileSync(join(userData, 'provider-secrets.json'), 'utf8')
    assert.ok(!secrets.includes(CURSOR_KEY), 'the key is never written in the clear')
    assert.match(secrets, new RegExp(first))
  })

  it('will not keep a key on a computer that cannot encrypt it', async () => {
    const id = newestId(await profiles.addProviderProfile('cursor', 'No keychain'), 'cursor')
    state.safeStorageAvailable = false
    await assert.rejects(profiles.setProviderApiKey(id, CURSOR_KEY), /cannot encrypt/)
    await profiles.removeProviderProfile(id)
  })

  it('reads the Cursor model list, falling back when the CLI cannot answer', async () => {
    const list = await profiles.listProviderModels('cursor', null)
    assert.equal(list.providerId, 'cursor')
    assert.ok(list.models.length >= 1)
  })
})

describe('provider accounts: editing, choosing and removing', () => {
  it('renames an account and turning it off clears the choice', async () => {
    const before = await profiles.addProviderProfile('cursor', 'Rename me')
    const id = newestId(before, 'cursor')
    await profiles.setProviderApiKey(id, CURSOR_KEY)
    await profiles.selectProviderProfile('cursor', id)
    const renamed = await profiles.updateProviderProfile(id, { label: 'Renamed' })
    assert.equal(renamed.profiles.find((p) => p.id === id)?.label, 'Renamed')
    const off = await profiles.updateProviderProfile(id, { enabled: false })
    assert.equal(off.profiles.find((p) => p.id === id)?.enabled, false)
    assert.notEqual(off.selected.cursor, id)
    await assert.rejects(profiles.updateProviderProfile(id, null), /Nothing to change/)
    await assert.rejects(profiles.updateProviderProfile(id, { enabled: 'yes' }), /true or false/)
    await assert.rejects(profiles.updateProviderProfile(id, { label: '' }), /name is required/)
    await assert.rejects(profiles.selectProviderProfile('cursor', id), /turned off/)
  })

  it('checks the provider and the account when choosing', async () => {
    await assert.rejects(profiles.selectProviderProfile('nope', null), /Unknown provider/)
    await assert.rejects(profiles.selectProviderProfile('cursor', null), /API key account first/)
    await assert.rejects(profiles.selectProviderProfile('codex', 'not-an-id'), /no longer exists/)
    const cursorId = newestId(await profiles.addProviderProfile('cursor', 'Other'), 'cursor')
    await assert.rejects(profiles.selectProviderProfile('codex', cursorId), /another provider/)
    const terminal = await profiles.selectProviderProfile('codex', null)
    assert.equal(terminal.selected.codex, null)
  })

  it('validates what it is given before touching storage', async () => {
    await assert.rejects(profiles.addProviderProfile('gemini', 'x'), /Unknown provider/)
    await assert.rejects(profiles.addProviderProfile('cursor', 42), /name is required/)
    await assert.rejects(profiles.addProviderProfile('cursor', 'x'.repeat(61)), /at most 60/)
    await assert.rejects(profiles.signInProviderProfile(7), /Unknown account/)
    await assert.rejects(profiles.cancelProviderSignIn('missing'), /no longer exists/)
    await assert.rejects(profiles.listProviderModels('nope', null), /Unknown provider/)
  })

  it('caps a provider at twelve accounts', async () => {
    const count = () =>
      profiles.addProviderProfile('cursor', 'Filler').then((s) => managed(s, 'cursor').length)
    let total = await count()
    while (total < 12) total = await count()
    await assert.rejects(profiles.addProviderProfile('cursor', 'One too many'), /at most 12/)
  })

  it('removes an account with its key and its folder', async () => {
    const snapshot = await profiles.addProviderProfile('openrouter', 'Removable')
    const id = newestId(snapshot, 'openrouter')
    await profiles.setProviderApiKey(id, OPENROUTER_KEY)
    const folder = join(userData, 'provider-accounts', 'openrouter', id)
    assert.ok(existsSync(folder))
    const after = await profiles.removeProviderProfile(id)
    assert.equal(
      after.profiles.some((p) => p.id === id),
      false,
    )
    assert.equal(existsSync(folder), false)
    assert.doesNotMatch(
      readFileSync(join(userData, 'provider-secrets.json'), 'utf8'),
      new RegExp(id),
    )
  })
})

describe('provider accounts: OpenRouter', () => {
  it('needs a key before it lists models', async () => {
    const list = await profiles.listProviderModels('openrouter', null)
    assert.deepEqual(list.models, [])
    assert.match(list.error ?? '', /Add an OpenRouter API key/)
    assert.equal(await profiles.openRouterKey(), null)
  })

  it('checks a key, stores it, tells the listener, and lists only tool-capable models', async () => {
    const heard: Array<string | null> = []
    profiles.onOpenRouterKeyChange((key) => heard.push(key))
    const id = newestId(await profiles.addProviderProfile('openrouter', 'Router'), 'openrouter')
    await assert.rejects(
      profiles.setProviderApiKey(id, 'sk-or-v1-wrongwrongwrong'),
      /could not validate/,
    )
    const snapshot = await profiles.setProviderApiKey(id, OPENROUTER_KEY)
    assert.equal(snapshot.selected.openrouter, id)
    assert.equal(heard.at(-1), OPENROUTER_KEY)
    assert.equal(await profiles.openRouterKey(), OPENROUTER_KEY)
    const list = await profiles.listProviderModels('openrouter', null)
    assert.deepEqual(
      list.models.map((model) => [model.id, model.efforts]),
      [['acme/tool-model', ['low', 'medium', 'high']]],
    )
    const calls = seen.filter((url) => url.includes('/models')).length
    await profiles.listProviderModels('openrouter', null)
    assert.equal(seen.filter((url) => url.includes('/models')).length, calls, 'served from cache')
  })

  it('shows an environment key as a Terminal-style account', async () => {
    await profiles.forgetLocalLlmData()
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-from-environment'
    try {
      const snapshot = await profiles.selectProviderProfile('openrouter', null)
      const ambient = snapshot.profiles.find((p) => p.providerId === 'openrouter' && p.id === null)
      assert.equal(ambient?.label, 'Environment key')
      assert.equal(await profiles.openRouterKey(), 'sk-or-v1-from-environment')
    } finally {
      delete process.env.OPENROUTER_API_KEY
    }
  })
})

describe('provider accounts: Codex and Claude model lists', () => {
  it('uses the Claude catalogue and the Codex fallback until Codex has run', async () => {
    const claude = await profiles.listProviderModels('claude', null)
    assert.ok(claude.models.length > 1)
    assert.equal(claude.error, null)
    const codex = await profiles.listProviderModels('codex', null)
    assert.equal(codex.models.length, 1)
    assert.match(codex.error ?? '', /Run Codex once/)
  })

  it('reads the Codex model cache, listing only models marked for the picker', async () => {
    writeFileSync(
      join(codexHome, 'models_cache.json'),
      JSON.stringify({
        models: [
          {
            slug: 'gpt-listed',
            display_name: 'Listed',
            visibility: 'list',
            supported_reasoning_levels: [],
          },
          { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' },
        ],
      }),
    )
    await profiles.forgetLocalLlmData()
    const codex = await profiles.listProviderModels('codex', null)
    // The account's own default comes first, then the models Codex lists for the picker.
    assert.deepEqual(
      codex.models.map((model) => model.id),
      ['default', 'gpt-listed'],
    )
    assert.equal(codex.error, null)
  })
})

describe('provider accounts: forgetting local data', () => {
  it('drops every account, key, folder and usage reading', async () => {
    const id = newestId(await profiles.addProviderProfile('cursor', 'Forget me'), 'cursor')
    await profiles.setProviderApiKey(id, CURSOR_KEY)
    writeFileSync(join(userData, 'provider-usage.jsonl'), '{}\n')
    await profiles.forgetLocalLlmData()
    const doc = JSON.parse(readFileSync(join(userData, 'provider-profiles.json'), 'utf8'))
    assert.deepEqual(doc.profiles, [])
    assert.equal(readFileSync(join(userData, 'provider-secrets.json'), 'utf8'), '{}')
    assert.equal(existsSync(join(userData, 'provider-accounts')), false)
    assert.equal(existsSync(join(userData, 'provider-usage.jsonl')), false)
  })
})
