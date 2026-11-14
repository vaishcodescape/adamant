import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Hono } from 'hono'
import { codeForStatus, PublicError, publicMessage, scrubEndpoints } from '@adamant/contract'
import { finalRunReason, publicRunReason } from '../../server/agent/public-errors.ts'
import { installErrorHandlers } from '../../server/api/errors.ts'
import { GitHubApiError } from '../../server/worker/github.ts'

describe('public errors: what a message may say', () => {
  it('takes our endpoints out of text bound for a person', () => {
    const cases: [string, string, boolean][] = [
      [
        "Can't reach the Adamant API at http://localhost:8787. Try again.",
        "Can't reach the Adamant API at a service. Try again.",
        false,
      ],
      [
        'GitHub GET /repos/acme/demo/actions/jobs/116308657259/logs failed: 415',
        'GitHub a request failed: 415',
        true,
      ],
      [
        '429 The usage limit has been reached\n\nTroubleshooting URL: https://docs.langchain.com/oss/errors/MODEL_RATE_LIMIT/',
        '429 The usage limit has been reached',
        true,
      ],
      ['connect ECONNREFUSED 127.0.0.1:5432', 'connect ECONNREFUSED a service', true],
      ['getaddrinfo ENOTFOUND api.github.com', 'getaddrinfo ENOTFOUND a service', true],
      ['postgres://adamant:pw@db.internal:5432/adamant refused', 'a service refused', true],
      [
        'ENOENT: no such file, open /tmp/adamant-workspaces/run-1/.git/config',
        'ENOENT: no such file, open a path',
        true,
      ],
    ]
    for (const [text, expected, paths] of cases)
      assert.equal(scrubEndpoints(text, { paths }), expected)
  })

  it('keeps what is the person’s own: repository locations, and their folders on the desktop', () => {
    const repo = 'Patch failed at src/app.ts:42 and sum.test.js:2 in acme/demo'
    assert.equal(scrubEndpoints(repo, { paths: true }), repo)
    const folder = 'Not a git repository: /Users/me/code/app'
    assert.equal(scrubEndpoints(folder), folder)
  })

  it('shows a message written for the person as it is, and never an empty one', () => {
    const written = new PublicError(
      'invalid',
      'Enter a web address, such as github.com or localhost:3000.',
    )
    assert.equal(publicMessage(written), written.message)
    assert.equal(publicMessage(new Error('https://api.internal:9000')), 'a service')
    assert.equal(publicMessage(new Error(''), 'fallback'), 'fallback')
    assert.equal(
      publicMessage({ not: 'an error' }),
      'Something went wrong on our side. Try again in a moment.',
    )
    assert.equal(codeForStatus(429), 'rate_limited')
    assert.equal(codeForStatus(503), 'unavailable')
    assert.equal(codeForStatus(500), 'internal')
  })
})

describe('public errors: what a heal’s timeline says', () => {
  it('describes a GitHub refusal by what it means, never by the route', () => {
    const reason = publicRunReason(
      new GitHubApiError(415, 'GitHub GET /repos/acme/demo/actions/jobs/1/logs failed: 415'),
    )
    assert.equal(reason, 'GitHub rejected a request this heal made.')
    assert.match(publicRunReason(new GitHubApiError(403, 'x')), /GitHub refused access/)
    assert.match(publicRunReason(new GitHubApiError(502, 'x')), /GitHub had a problem/)
  })

  it('does not promise a retry for a run that ends where it failed', () => {
    assert.equal(
      finalRunReason(new GitHubApiError(502, 'x')),
      'GitHub had a problem answering. Start the heal again to retry.',
    )
    assert.equal(
      finalRunReason(new GitHubApiError(403, 'x')),
      publicRunReason(new GitHubApiError(403, 'x')),
    )
  })

  it('describes database and network failures without their addresses', () => {
    const pg = Object.assign(new Error('connection to server at "db.internal" failed'), {
      code: '57P01',
      severity: 'FATAL',
    })
    assert.equal(
      publicRunReason(pg),
      "Adamant's database was unavailable. The heal will try again.",
    )
    const network = Object.assign(new Error('connect ECONNREFUSED 10.0.0.4:443'), {
      code: 'ECONNREFUSED',
    })
    assert.match(publicRunReason(network), /could not be reached/)
    assert.match(
      publicRunReason(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })),
      /could not be reached/,
    )
  })

  it('keeps any other reason’s words, without endpoints or the worker’s paths', () => {
    assert.equal(
      publicRunReason(
        new Error(
          'Sandbox could not write /var/adamant/workspaces/run-9/out to https://cache.internal/x',
        ),
      ),
      'Sandbox could not write a path to a service',
    )
  })
})

describe('public errors: what the API answers', () => {
  function app() {
    const errors: unknown[][] = []
    const original = console.error
    console.error = (...parts: unknown[]) => void errors.push(parts)
    const hono = new Hono()
    installErrorHandlers(hono)
    hono.get('/boom', () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:5432 (postgres://u:p@db:5432/x)')
    })
    hono.get('/public', () => {
      throw new PublicError('rate_limited', undefined, { status: 429 })
    })
    return { hono, errors, restore: () => (console.error = original) }
  }

  it('answers an unexpected failure with a reference only, and logs the failure under it', async () => {
    const { hono, errors, restore } = app()
    try {
      const response = await hono.request('/boom')
      assert.equal(response.status, 500)
      const body = (await response.json()) as { error: string; code: string; reference: string }
      assert.equal(body.code, 'internal')
      assert.match(body.reference, /^[0-9a-f]{8}$/)
      assert.doesNotMatch(JSON.stringify(body), /ECONNREFUSED|5432|postgres/)
      assert.match(String(errors[0]?.[0]), new RegExp(body.reference))
      assert.match(String(errors[0]?.[1]), /ECONNREFUSED/)
    } finally {
      restore()
    }
  })

  it('answers a public error with its own words, and an unknown route with JSON', async () => {
    const { hono, restore } = app()
    try {
      const limited = await hono.request('/public')
      assert.equal(limited.status, 429)
      assert.deepEqual(await limited.json(), {
        error: 'Too many requests. Wait a moment and try again.',
        code: 'rate_limited',
      })
      const missing = await hono.request('/nowhere')
      assert.equal(missing.status, 404)
      assert.deepEqual(await missing.json(), { error: 'Not found', code: 'not_found' })
    } finally {
      restore()
    }
  })
})
