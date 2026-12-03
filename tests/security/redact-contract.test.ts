// Exact-output tests for the secret redactor (server/shared/redact.ts). Each pattern is checked
// at its edge: the shortest value it must mask and a near miss it must leave alone, so a changed
// pattern, limit or replacement is caught (these were the mutants that survived Stryker).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  REDACTED,
  redactStructuredValue,
  redactTelemetryText,
  redactText,
} from '../../server/shared/redact.ts'

describe('redactText: token shapes', () => {
  it('masks a Slack token of ten characters or more, and not a shorter one', () => {
    assert.equal(redactText('slack xoxb-1234567890 end'), `slack ${REDACTED} end`)
    for (const kind of ['a', 'p', 'r', 's']) {
      assert.equal(redactText(`xox${kind}-abcdefghij`), REDACTED)
    }
    assert.equal(redactText('xoxb-short'), 'xoxb-short')
    assert.equal(redactText('xoxz-abcdefghijkl'), 'xoxz-abcdefghijkl')
  })

  it('masks an npm token of sixteen characters or more, and not a shorter one', () => {
    assert.equal(redactText('npm_ABCDEFGHIJKLMNOP'), REDACTED)
    assert.equal(redactText('npm_ABCDEFGHIJKLMNO'), 'npm_ABCDEFGHIJKLMNO')
  })

  it('keeps the user and host of a URL and masks only its password', () => {
    assert.equal(
      redactText('http://deploy:hunter22@ci.local/x'),
      `http://deploy:${REDACTED}@ci.local/x`,
    )
    assert.equal(redactText('https://u:p4ss@github.com'), `https://u:${REDACTED}@github.com`)
    assert.equal(redactText('postgres://app:pw@db:5432/x'), `postgres://app:${REDACTED}@db:5432/x`)
    assert.equal(redactText('postgresql://app:pw@db/x'), `postgresql://app:${REDACTED}@db/x`)
    assert.equal(redactText('ftp://app:pw@host'), 'ftp://app:pw@host')
    assert.equal(redactText('https://github.com/a/b'), 'https://github.com/a/b')
  })

  it('masks the value of every sensitive variable and keeps its name', () => {
    const names = [
      'GITHUB_WEBHOOK_SECRET',
      'GITHUB_APP_PRIVATE_KEY',
      'ADAMANT_GIT_TOKEN',
      'ADAMANT_SESSION',
      'OPENROUTER_API_KEY',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'CURSOR_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ADAMANT_CODEX_ACCESS_TOKEN',
      'AWS_SECRET_ACCESS_KEY',
    ]
    for (const name of names) {
      assert.equal(redactText(`${name}=plainvalue123`), `${name}=${REDACTED}`, name)
    }
    assert.equal(redactText('OPENAI_API_KEY = "two words"'), `OPENAI_API_KEY = ${REDACTED}`)
    assert.equal(redactText("CURSOR_API_KEY='quoted value'"), `CURSOR_API_KEY=${REDACTED}`)
    assert.equal(redactText('openai_api_key=lower'), `openai_api_key=${REDACTED}`)
    assert.equal(redactText('PUBLIC_URL=https://example.com'), 'PUBLIC_URL=https://example.com')
  })

  it('keeps the line count of a multi-line private key', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nAAAA\nBBBB\n-----END RSA PRIVATE KEY-----'
    assert.equal(redactText(`before\n${pem}\nafter`), `before\n${REDACTED}\n\n\n\nafter`)
  })
})

describe('redactText: extra secrets', () => {
  it('masks every copy of a known secret of six characters or more', () => {
    assert.equal(redactText('a abcdef b abcdef', ['abcdef']), `a ${REDACTED} b ${REDACTED}`)
  })

  it('leaves a secret shorter than six characters, which would mask ordinary words', () => {
    assert.equal(redactText('id abcde', ['abcde']), 'id abcde')
  })

  it('leaves text unchanged when nothing in it is secret', () => {
    assert.equal(redactText('build passed in 3s'), 'build passed in 3s')
    assert.equal(redactText('build passed in 3s', ['not-present']), 'build passed in 3s')
  })
})

describe('redactStructuredValue', () => {
  const nest = (levels: number): unknown => {
    let value: unknown = 'leaf'
    for (let level = 0; level < levels; level++) value = { child: value }
    return value
  }
  const leafOf = (value: unknown): unknown => {
    let current = value
    while (typeof current === 'object' && current !== null && 'child' in current) {
      current = (current as { child: unknown }).child
    }
    return current
  }

  it('scrubs strings at any depth up to eight levels', () => {
    assert.equal(leafOf(redactStructuredValue(nest(8))), 'leaf')
  })

  it('replaces anything nested deeper than eight levels', () => {
    assert.equal(leafOf(redactStructuredValue(nest(9))), REDACTED)
    assert.equal(leafOf(redactStructuredValue(nest(20))), REDACTED)
  })

  it('keeps arrays as arrays and scrubs each item', () => {
    const token = `ghp_${'a'.repeat(20)}`
    assert.deepEqual(
      redactStructuredValue([token, 1, null, { auth: `Bearer ${'b'.repeat(16)}` }]),
      [REDACTED, 1, null, { auth: REDACTED }],
    )
  })

  it('passes numbers, booleans, null and undefined through untouched', () => {
    assert.equal(redactStructuredValue(42), 42)
    assert.equal(redactStructuredValue(false), false)
    assert.equal(redactStructuredValue(null), null)
    assert.equal(redactStructuredValue(undefined), undefined)
  })

  it('applies extra secrets inside objects without changing the original', () => {
    const original = { message: 'lease abcdef1234 held', list: ['abcdef1234'] }
    const copy = structuredClone(original)
    assert.deepEqual(redactStructuredValue(original, ['abcdef1234']), {
      message: `lease ${REDACTED} held`,
      list: [REDACTED],
    })
    assert.deepEqual(original, copy)
  })
})

describe('redactTelemetryText', () => {
  it('masks every token-like key and writes it as key=[redacted]', () => {
    const cases: Array<[string, string]> = [
      ['leaseToken=abc123', 'leaseToken'],
      ['lease_token=abc123', 'lease_token'],
      ['lease-token: abc123', 'lease-token'],
      ['fenceToken=abc123', 'fenceToken'],
      ['fence_token=abc123', 'fence_token'],
      ['apiKey=abc123', 'apiKey'],
      ['api_key = abc123', 'api_key'],
      ['secret: abc123', 'secret'],
      ['password=hunter2', 'password'],
      ['TOKEN=abc123', 'TOKEN'],
    ]
    for (const [input, key] of cases) {
      assert.equal(redactTelemetryText(`${input}, next`), `${key}=${REDACTED}, next`, input)
    }
  })

  it('masks explicit secrets of six characters or more after trimming', () => {
    assert.equal(redactTelemetryText('held by f3nce-99', ['f3nce-99']), `held by ${REDACTED}`)
    assert.equal(redactTelemetryText('id abc', ['  abc   ']), 'id abc')
    assert.equal(redactTelemetryText('count 7', [7 as unknown as string]), 'count 7')
  })

  it('also applies the free-text shapes', () => {
    assert.equal(redactTelemetryText(`auth ghp_${'x'.repeat(20)}`), `auth ${REDACTED}`)
    assert.equal(redactTelemetryText('worker started'), 'worker started')
  })
})
