import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  HEAL_PROVIDERS,
  PROVIDER_BINARIES,
  PROVIDER_DEFINITIONS,
  PROVIDER_IDS,
  PROVIDER_SHORT_LABELS,
  isProviderId,
  providerRecord,
} from '../packages/contract/src/providers.ts'
import { CLI_SEARCH_NAMES } from './helpers/provider-tables.ts'
import * as shared from '../packages/desktop-contract/src/index.ts'
import { apiAdapter } from '../server/agent/providers/registry.ts'
import { PROVIDER_LABEL, ProviderUnavailableError } from '../server/agent/providers/limits.ts'

describe('provider definitions', () => {
  it('has one complete definition per provider id', () => {
    assert.deepEqual(Object.keys(PROVIDER_DEFINITIONS).sort(), [...PROVIDER_IDS].sort())
    for (const id of PROVIDER_IDS) {
      const definition = PROVIDER_DEFINITIONS[id]
      assert.equal(definition.id, id)
      assert.ok(definition.label && definition.shortLabel)
      assert.equal(Boolean(definition.binary), id !== 'openrouter')
    }
  })

  it('tries heals in priority order and keeps the display order separate', () => {
    assert.deepEqual([...HEAL_PROVIDERS], ['codex', 'claude', 'cursor', 'openrouter'])
    assert.deepEqual([...PROVIDER_IDS], ['claude', 'codex', 'cursor', 'openrouter'])
  })

  it('derives every table from the definitions, so none can drift', () => {
    assert.deepEqual(
      PROVIDER_BINARIES,
      providerRecord((definition) => definition.binary),
    )
    assert.deepEqual(PROVIDER_LABEL, PROVIDER_SHORT_LABELS)
    assert.deepEqual([...shared.PROVIDER_IDS], [...PROVIDER_IDS])
    assert.deepEqual([...shared.HEAL_PROVIDERS], [...HEAL_PROVIDERS])
    assert.deepEqual(CLI_SEARCH_NAMES(), PROVIDER_BINARIES)
  })

  it('knows a provider id when it sees one', () => {
    assert.ok(isProviderId('codex'))
    assert.ok(!isProviderId('gpt'))
    assert.ok(!isProviderId(undefined))
  })
})

describe('API adapters', () => {
  // A home with no Codex login, so only the keys and the gateway decide.
  const bare = { CODEX_HOME: '/nonexistent/adamant-codex' }

  it('reaches Codex by its key, and says what is missing when there is none', () => {
    const codex = apiAdapter('codex')
    assert.equal(codex.via(bare), null)
    assert.equal(codex.via({ ...bare, OPENAI_API_KEY: 'sk-x' }), 'OPENAI_API_KEY')
    assert.equal(codex.via({ ...bare, OPENAI_API_KEY: '   ' }), null)
    assert.equal(codex.endpoint(undefined, { ...bare, OPENAI_API_KEY: 'sk-x' }).apiKey, 'sk-x')
    assert.equal(codex.endpoint('sk-explicit', bare).apiKey, 'sk-explicit')
    assert.throws(() => codex.endpoint(undefined, bare), /Codex CLI/)
  })

  it('reaches Claude by a setup token, and otherwise by an API key', () => {
    const claude = apiAdapter('claude')
    const token = `sk-ant-oat01-${'a'.repeat(24)}`
    assert.equal(claude.via({}), null)
    assert.equal(claude.via({ ANTHROPIC_API_KEY: 'sk-ant' }), 'ANTHROPIC_API_KEY')
    assert.equal(claude.via({ CLAUDE_CODE_OAUTH_TOKEN: token }), 'CLAUDE_CODE_OAUTH_TOKEN')
    assert.equal(
      claude.via({ ANTHROPIC_API_KEY: 'sk-ant', CLAUDE_CODE_OAUTH_TOKEN: token }),
      'CLAUDE_CODE_OAUTH_TOKEN',
    )
    assert.equal(claude.endpoint(undefined, { CLAUDE_CODE_OAUTH_TOKEN: token }).bearer, true)
    assert.equal(claude.endpoint(undefined, { ANTHROPIC_API_KEY: 'sk-ant' }).bearer, undefined)
    assert.throws(() => claude.endpoint(undefined, {}), /CLAUDE_CODE_OAUTH_TOKEN/)
  })

  it('has no model API for Cursor, which runs through its CLI', () => {
    assert.throws(() => apiAdapter('cursor'), ProviderUnavailableError)
  })
})
