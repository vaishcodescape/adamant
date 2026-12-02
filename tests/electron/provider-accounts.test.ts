import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  apiKey,
  asksForCode,
  claudeIdentity,
  claudeSetupToken,
  codexConfigModel,
  codexDefaultModel,
  codexIdentity,
  codexSubscription,
  cursorIdentity,
  deviceCode,
  failureLine,
  fallbackModels,
  parseCodexModelCache,
  parseCursorModels,
  profileLabel,
  SHARED_ENTRIES,
  signInUrl,
} from '../../apps/desktop/src/main/provider-accounts.mts'

const jwt = (claims: object) =>
  `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`

describe('provider model lists', () => {
  it('reads Codex models with their own effort levels and leaves out hidden ones', () => {
    const models = parseCodexModelCache({
      models: [
        {
          slug: 'gpt-6.1-sol',
          display_name: 'GPT-6.1-Sol',
          description: 'Latest workhorse model',
          visibility: 'list',
          supported_reasoning_levels: [
            { effort: 'low' },
            { effort: 'high' },
            { effort: 'max' },
            { effort: 'ultra' },
          ],
        },
        { slug: 'codex-auto-review', display_name: 'Review', visibility: 'hide' },
        { slug: '--help', display_name: 'Flag', visibility: 'list' },
      ],
    })
    assert.deepEqual(
      models?.map((model) => model.id),
      ['default', 'gpt-6.1-sol'],
    )
    assert.deepEqual(models?.[1], {
      id: 'gpt-6.1-sol',
      label: 'GPT-6.1-Sol',
      description: 'Latest workhorse model',
      efforts: ['low', 'high', 'max'],
    })
    assert.equal(parseCodexModelCache({ nothing: true }), null)
  })

  it('reads the list cursor-agent models prints, colours and all', () => {
    const output = [
      '\u001b[2mAvailable models\u001b[22m',
      '',
      '\u001b[36mauto\u001b[39m \u001b[2m- Auto\u001b[22m',
      '\u001b[32mcomposer-2.5\u001b[39m \u001b[2m- Composer 2.5\u001b[22m\u001b[2m (current, default)\u001b[22m',
      '\u001b[36mclaude-opus-5-5\u001b[39m \u001b[2m- Claude Opus 5.5\u001b[22m',
      '\u001b[36mgpt-5.6-sol\u001b[39m',
      '',
      "\u001b[2mTip: use --model <id> to switch. Parameterized models also accept 'x[effort=high]'.\u001b[22m",
    ].join('\n')
    const models = parseCursorModels(output)
    assert.deepEqual(
      models?.map((model) => [model.id, model.label]),
      [
        ['default', 'Default'],
        ['auto', 'Auto'],
        ['composer-2.5', 'Composer 2.5'],
        ['claude-opus-5-5', 'Claude Opus 5.5'],
        ['gpt-5.6-sol', 'gpt-5.6-sol'],
      ],
    )
    assert.ok(models?.every((model) => model.efforts.length === 0))
    assert.equal(parseCursorModels("Error: Authentication required. Run 'agent login'"), null)
  })

  it('falls back to what each CLI is configured with', () => {
    assert.deepEqual(
      fallbackModels('cursor').map((model) => model.id),
      ['default'],
    )
    assert.ok(fallbackModels('claude').some((model) => model.id === 'claude-opus-5-5'))
  })
})

describe('provider account identities', () => {
  it('reads who a Codex home is signed in as without returning a token', () => {
    const identity = codexIdentity({
      tokens: {
        id_token: jwt({
          email: 'dev@example.com',
          'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' },
        }),
        access_token: 'secret-access',
      },
    })
    assert.deepEqual(identity, {
      email: 'dev@example.com',
      plan: 'ChatGPT Plus',
      organization: null,
    })
    assert.ok(!JSON.stringify(identity).includes('secret-access'))
    assert.deepEqual(codexIdentity({ OPENAI_API_KEY: 'sk-test-key' }), {
      email: null,
      plan: 'OpenAI API key',
      organization: null,
    })
    assert.equal(codexIdentity({}), null)
  })

  it('reads claude auth status --json', () => {
    assert.deepEqual(
      claudeIdentity({
        loggedIn: true,
        authMethod: 'claude.ai',
        email: 'dev@example.com',
        orgName: "dev@example.com's Organization",
        subscriptionType: 'pro',
      }),
      {
        signedIn: true,
        identity: {
          email: 'dev@example.com',
          plan: 'Claude Pro',
          organization: "dev@example.com's Organization",
        },
      },
    )
    assert.deepEqual(claudeIdentity({ loggedIn: false }), { signedIn: false, identity: null })
  })

  it('reads cursor-agent status', () => {
    assert.deepEqual(cursorIdentity('\u001b[32m✓\u001b[39m Logged in as dev@example.com'), {
      signedIn: true,
      identity: { email: 'dev@example.com', plan: null, organization: null },
    })
    assert.equal(cursorIdentity('Logged in (unable to fetch user details)').signedIn, true)
    assert.equal(cursorIdentity('Not logged in').signedIn, false)
  })
})

describe('provider sign-in', () => {
  it('finds the page and the device code a CLI prints', () => {
    const codex =
      'Follow these steps to sign in:\n1. Open https://auth.openai.com/codex/device.\n2. Enter this one-time code: WXYZ-12345\n'
    assert.equal(signInUrl(codex), 'https://auth.openai.com/codex/device')
    assert.equal(deviceCode(codex), 'WXYZ-12345')
    assert.equal(asksForCode('Paste code here if prompted >'), true)
    assert.equal(asksForCode('Opening browser to sign in…'), false)
  })

  it('validates what the renderer sends', () => {
    assert.equal(profileLabel('  Work   account '), 'Work account')
    assert.throws(() => profileLabel(''), /required/)
    assert.throws(() => profileLabel('x'.repeat(61)), /60/)
    assert.throws(() => apiKey('short'), /API key/)
    assert.throws(() => apiKey('key with spaces in it, quite long'), /API key/)
    assert.equal(apiKey('  key_0123456789abcdef  '), 'key_0123456789abcdef')
  })

  it('reads a Codex subscription without its refresh token', () => {
    const accessToken = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 })
    const login = codexSubscription({
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        account_id: 'acct_1',
        refresh_token: 'refresh-secret',
        id_token: 'id-secret',
      },
    })
    assert.deepEqual(login, { accessToken, accountId: 'acct_1' })
    assert.equal(JSON.stringify(login)?.includes('refresh-secret'), false)
    assert.equal(
      codexSubscription({
        auth_mode: 'chatgpt',
        tokens: { access_token: jwt({ exp: 1 }), account_id: 'acct_1' },
      }),
      null,
    )
    assert.equal(codexSubscription({ OPENAI_API_KEY: 'sk-test-key-value' }), null)
  })

  it('reads the Codex model a ChatGPT account can be asked for', () => {
    assert.equal(
      codexConfigModel('model = "gpt-6.2-sol"\n[projects]\nmodel = "other"\n'),
      'gpt-6.2-sol',
    )
    assert.equal(codexConfigModel('model = "gpt-6"\n'), undefined)
    assert.equal(
      codexDefaultModel({
        models: [
          { slug: 'gpt-6-sol', visibility: 'list', priority: 5, supported_in_api: true },
          { slug: 'gpt-reserve', visibility: 'hide', priority: 0, supported_in_api: true },
          { slug: 'gpt-6.2-sol', visibility: 'list', priority: 1, supported_in_api: true },
        ],
      }),
      'gpt-6.2-sol',
    )
  })

  it('reads a Claude setup token and leaves a short-lived oauth token', () => {
    const token = `sk-ant-oat01-${'a'.repeat(24)}`
    assert.equal(
      claudeSetupToken({ claudeAiOauth: { accessToken: token, refreshToken: 'r' } }),
      token,
    )
    assert.equal(claudeSetupToken({ claudeAiOauth: { accessToken: 'sk-ant-short' } }), null)
    assert.equal(
      claudeSetupToken({ claudeAiOauth: { accessToken: token, expiresAt: 1 } }, 10_000),
      null,
    )
  })

  it('never shares a credential file into a managed account folder', () => {
    assert.ok(!SHARED_ENTRIES.claude.includes('.claude.json'))
    assert.ok(!SHARED_ENTRIES.codex.includes('auth.json'))
  })

  it('reports a failure without anything token-shaped', () => {
    assert.equal(
      failureLine('Starting…\nError: token sk-abcdefghijklmnop was rejected'),
      'Error: token [redacted] was rejected',
    )
  })
})
