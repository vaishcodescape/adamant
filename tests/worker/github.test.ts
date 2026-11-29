import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  createGitHubClient,
  privateKeyProblem,
  readGitHubAppConfig,
  GitHubApiError,
  GitHubTreeTruncatedError,
  type FetchLike,
} from '../../server/worker/github.ts'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

const config = { appId: '12345', privateKey, apiBaseUrl: 'https://api.github.test' }

type Recorded = {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  signal?: AbortSignal | null
}

function stubFetch(routes: Record<string, unknown>) {
  const calls: Recorded[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    const method = init?.method ?? 'GET'
    calls.push({
      url,
      method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      ...(init?.signal === undefined ? {} : { signal: init.signal }),
    })

    // A route may be pinned to a method: `'PUT /pulls/7/merge'`.
    const key = Object.keys(routes).find((route) => {
      const [routeMethod, routePath] = route.includes(' ') ? route.split(' ') : [null, route]
      if (routeMethod && routeMethod !== method) return false
      return url.endsWith(String(routePath)) || url.includes(String(routePath))
    })
    const payload = key ? routes[key] : undefined

    if (payload === undefined) {
      return new Response('not found', { status: 404 })
    }
    if (payload instanceof Response) {
      return payload.clone()
    }
    if (typeof payload === 'function') {
      return (payload as (url: string, init?: RequestInit) => Promise<Response> | Response)(
        url,
        init,
      )
    }
    if (typeof payload === 'string') {
      return new Response(payload, { status: 200, headers: { 'content-type': 'text/plain' } })
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  return { calls, fetchImpl }
}

describe('GitHub App client', () => {
  it('mints an installation token with a signed app JWT', async () => {
    const { calls, fetchImpl } = stubFetch({ '/access_tokens': { token: 'ghs_minted' } })
    const client = createGitHubClient(config, fetchImpl)

    const token = await client.installationToken('99')

    assert.equal(token, 'ghs_minted')
    assert.equal(calls[0]?.url, 'https://api.github.test/app/installations/99/access_tokens')
    assert.equal(calls[0]?.method, 'POST')

    const jwt = String(calls[0]?.headers.authorization).replace('Bearer ', '')
    const [header, payload] = jwt.split('.')
    assert.deepEqual(JSON.parse(Buffer.from(String(header), 'base64url').toString()), {
      alg: 'RS256',
      typ: 'JWT',
    })
    assert.equal(JSON.parse(Buffer.from(String(payload), 'base64url').toString()).iss, '12345')
  })

  it('reuses an installation token from memory until shortly before it expires', async () => {
    const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString()
    const { calls, fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted', expires_at: expiresAt },
      '/pulls': { number: 5, html_url: 'https://github.com/acme/eval/pull/5' },
    })
    const client = createGitHubClient(config, fetchImpl)

    await client.createPullRequest({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      head: 'adamant/run-1',
      base: 'main',
      title: 'fix',
      body: 'body',
    })
    await client.createPullRequest({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      head: 'adamant/run-1',
      base: 'main',
      title: 'fix',
      body: 'body',
    })

    assert.equal(calls.filter((call) => call.url.endsWith('/access_tokens')).length, 1)
  })

  it('mints again when the held token is about to expire or carried no expiry', async () => {
    const soon = new Date(Date.now() + 2 * 60_000).toISOString()
    const expiring = stubFetch({ '/access_tokens': { token: 'ghs_minted', expires_at: soon } })
    const client = createGitHubClient(config, expiring.fetchImpl)
    await client.installationToken('99')
    await client.installationToken('99')
    assert.equal(expiring.calls.length, 2)

    const bare = stubFetch({ '/access_tokens': { token: 'ghs_minted' } })
    const once = createGitHubClient(config, bare.fetchImpl)
    await once.installationToken('99')
    await once.installationToken('99')
    assert.equal(bare.calls.length, 2)
  })

  it('shares one mint between concurrent first callers and forgets a failed one', async () => {
    const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString()
    let status = 500
    const calls: string[] = []
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url)
      return status === 500
        ? new Response('boom', { status })
        : Response.json({ token: 'ghs_minted', expires_at: expiresAt })
    }
    const client = createGitHubClient(config, fetchImpl)

    await assert.rejects(client.installationToken('99'), /Could not mint/)
    status = 200
    const [a, b] = await Promise.all([
      client.installationToken('99'),
      client.installationToken('99'),
    ])
    assert.equal(a, 'ghs_minted')
    assert.equal(b, 'ghs_minted')
    assert.equal(calls.length, 2, 'one failed mint, then one shared mint')
  })

  it('downloads the failed jobs only', async () => {
    const { calls, fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      '/actions/runs?head_sha': {
        workflow_runs: [
          { id: 1, conclusion: 'failure' },
          { id: 2, conclusion: 'success' },
        ],
      },
      '/actions/runs/1/jobs': {
        jobs: [
          { id: 10, name: 'build', conclusion: 'success' },
          { id: 11, name: 'test', conclusion: 'failure' },
        ],
      },
      '/actions/jobs/11/logs': 'not ok 1 - sum\nAssertionError: boom',
    })
    const client = createGitHubClient(config, fetchImpl)

    const logs = await client.failedJobLogs({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      headSha: 'deadbeef',
    })

    assert.match(logs, /=== job: test ===/)
    assert.match(logs, /AssertionError: boom/)
    assert.equal(
      calls.some((call) => call.url.includes('/actions/jobs/10/logs')),
      false,
      'a job that passed is never downloaded',
    )
    assert.equal(
      calls.some((call) => call.url.includes('/actions/runs/2/jobs')),
      false,
      'a workflow run that passed is never inspected',
    )
  })

  it('names only the steps that failed, with the workflow each came from', async () => {
    const { calls, fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      '/actions/runs?head_sha': {
        workflow_runs: [
          { id: 1, conclusion: 'failure', path: '.github/workflows/ci.yml' },
          { id: 2, conclusion: 'success', path: '.github/workflows/ok.yml' },
          { id: 3, conclusion: 'failure', path: '.github/workflows/lint.yml@refs/heads/main' },
        ],
      },
      '/actions/runs/1/jobs': {
        jobs: [
          {
            id: 10,
            name: 'build',
            conclusion: 'failure',
            steps: [
              { name: 'Install', conclusion: 'success' },
              { name: 'Compile', conclusion: 'failure' },
              { name: 'Package', conclusion: 'skipped' },
            ],
          },
          {
            id: 11,
            name: 'docs',
            conclusion: 'success',
            steps: [{ name: 'Render', conclusion: 'success' }],
          },
        ],
      },
      '/actions/runs/3/jobs': {
        jobs: [
          {
            id: 12,
            name: 'lint',
            conclusion: 'failure',
            steps: [{ name: 'ESLint', conclusion: 'failure' }],
          },
        ],
      },
    })
    const client = createGitHubClient(config, fetchImpl)

    const steps = await client.failedSteps({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      headSha: 'deadbeef',
    })

    assert.deepEqual(steps, [
      { workflowPath: '.github/workflows/ci.yml', job: 'build', step: 'Compile' },
      { workflowPath: '.github/workflows/lint.yml', job: 'lint', step: 'ESLint' },
    ])
    assert.equal(
      calls.some((call) => call.url.includes('/actions/runs/2/jobs')),
      false,
      'a workflow run that passed is never inspected',
    )
  })

  it('returns an empty log when nothing failed for that sha', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      '/actions/runs?head_sha': { workflow_runs: [{ id: 2, conclusion: 'success' }] },
    })
    const client = createGitHubClient(config, fetchImpl)

    const logs = await client.failedJobLogs({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      headSha: 'deadbeef',
    })

    assert.equal(logs, '')
  })

  const tested = 'ab12'.repeat(10)

  const ourPr = (overrides: Record<string, unknown> = {}) => ({
    state: 'open',
    merged: false,
    head: { ref: 'adamant/run-1', sha: tested, repo: { full_name: 'acme/eval' } },
    ...overrides,
  })

  const merge = (client: ReturnType<typeof createGitHubClient>) =>
    client.mergePullRequest({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      prNumber: 7,
      headRef: 'adamant/run-1',
      headSha: tested,
      commitTitle: 'Adamant run run-1 (#7)',
    })

  it('squash merges the pull request it is given once its head checks out', async () => {
    const { calls, fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      'PUT /pulls/7/merge': { merged: true },
      'GET /pulls/7': ourPr(),
    })
    const client = createGitHubClient(config, fetchImpl)

    await merge(client)

    const last = calls.at(-1)
    assert.equal(last?.method, 'PUT')
    assert.equal(last?.url, 'https://api.github.test/repos/acme/eval/pulls/7/merge')
    const body = JSON.parse(String(last?.body))
    assert.equal(body.merge_method, 'squash')
    // GitHub answers 409 instead of merging if the head moves after the read.
    assert.equal(body.sha, tested)
    assert.equal(calls.at(-2)?.url, 'https://api.github.test/repos/acme/eval/pulls/7')
  })

  it('refuses to merge a pull request whose head is not this run on this repo', async () => {
    const heads = [
      ourPr({ head: { ref: 'feature/x', sha: tested, repo: { full_name: 'acme/eval' } } }),
      ourPr({ head: { ref: 'adamant/run-1', sha: tested, repo: { full_name: 'mallory/eval' } } }),
      ourPr({ head: { ref: 'adamant/run-1', sha: tested, repo: null } }),
      ourPr({ state: 'closed' }),
      ourPr({ merged: true }),
    ]

    for (const pr of heads) {
      const { calls, fetchImpl } = stubFetch({
        '/access_tokens': { token: 'ghs_minted' },
        'PUT /pulls/7/merge': { merged: true },
        'GET /pulls/7': pr,
      })

      await assert.rejects(merge(createGitHubClient(config, fetchImpl)), /Refusing to merge PR #7/)
      assert.equal(
        calls.some((call) => call.method === 'PUT'),
        false,
        JSON.stringify(pr),
      )
    }
  })

  it('refuses to merge when someone pushed to the branch after the sandbox passed', async () => {
    const { calls, fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      'PUT /pulls/7/merge': { merged: true },
      'GET /pulls/7': ourPr({
        head: { ref: 'adamant/run-1', sha: 'beef'.repeat(10), repo: { full_name: 'acme/eval' } },
      }),
    })

    await assert.rejects(
      merge(createGitHubClient(config, fetchImpl)),
      /Refusing to merge PR #7: its head is beef.*, not the tested commit ab12/,
    )
    assert.equal(
      calls.some((call) => call.method === 'PUT'),
      false,
    )
  })

  it('reports a failed call by status without echoing the response body', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      'GET /pulls/7': ourPr(),
    })
    const client = createGitHubClient(config, fetchImpl)

    await assert.rejects(
      merge(client),
      /GitHub PUT \/repos\/acme\/eval\/pulls\/7\/merge failed: 404/,
    )
  })

  it('reads back pull request state and head identity', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      'GET /pulls/7': ourPr({ state: 'closed', merged: true }),
    })
    const client = createGitHubClient(config, fetchImpl)

    const state = await client.pullRequestState({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      prNumber: 7,
    })

    assert.deepEqual(state, {
      state: 'closed',
      merged: true,
      headRef: 'adamant/run-1',
      headSha: tested,
      headRepoFullName: 'acme/eval',
      mergeable: null,
    })
  })

  it('reads file contents at default branch or ref, returning null on 404', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      '/contents/package.json': '{"name":"eval"}',
    })
    const client = createGitHubClient(config, fetchImpl)

    const content = await client.getFileContents?.({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      path: 'package.json',
    })
    assert.equal(content, '{"name":"eval"}')

    const missing = await client.getFileContents?.({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      path: 'missing.json',
    })
    assert.equal(missing, null)
  })

  it('lists blob files at ref via git tree API, and represents genuinely empty tree as empty array', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      '/git/trees/head-sha-1?recursive=1': {
        sha: 'head-sha-1',
        tree: [
          { path: 'src/index.ts', type: 'blob' },
          { path: 'src', type: 'tree' },
          { path: 'package.json', type: 'blob' },
        ],
        truncated: false,
      },
      '/git/trees/empty-sha?recursive=1': {
        sha: 'empty-sha',
        tree: [],
        truncated: false,
      },
    })
    const client = createGitHubClient(config, fetchImpl)

    const files = await client.listFiles?.({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      ref: 'head-sha-1',
    })
    assert.deepEqual(files, ['src/index.ts', 'package.json'])

    const emptyFiles = await client.listFiles?.({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      ref: 'empty-sha',
    })
    assert.deepEqual(emptyFiles, [])
  })

  it('throws GitHubTreeTruncatedError when git tree API response is truncated', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      '/git/trees/huge-sha?recursive=1': {
        sha: 'huge-sha',
        tree: [{ path: 'file1.ts', type: 'blob' }],
        truncated: true,
      },
    })
    const client = createGitHubClient(config, fetchImpl)

    await assert.rejects(
      async () => {
        await client.listFiles?.({
          installationId: '99',
          owner: 'acme',
          name: 'eval',
          ref: 'huge-sha',
        })
      },
      (err: unknown) => {
        assert.ok(err instanceof GitHubTreeTruncatedError)
        assert.match(err.message, /truncated/)
        return true
      },
    )
  })

  it('propagates GitHubApiError on 404 instead of silently treating missing ref as empty', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
    })
    const client = createGitHubClient(config, fetchImpl)

    await assert.rejects(
      async () => {
        await client.listFiles?.({
          installationId: '99',
          owner: 'acme',
          name: 'eval',
          ref: 'non-existent-sha',
        })
      },
      (err: unknown) => {
        assert.ok(err instanceof GitHubApiError)
        assert.equal(err.status, 404)
        return true
      },
    )
  })

  it('gives every call a timeout', async () => {
    const { calls, fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      '/actions/runs?head_sha': { workflow_runs: [] },
    })
    const client = createGitHubClient(config, fetchImpl)

    await client.failedJobLogs({ installationId: '99', owner: 'acme', name: 'eval', headSha: 'a' })

    assert.equal(calls.length, 2)
    for (const call of calls) {
      assert.ok(call.signal instanceof AbortSignal, call.url)
    }
  })

  it('downloads logs a few at a time and keeps only their tail', async () => {
    const jobs = Array.from({ length: 10 }, (_, i) => ({
      id: 100 + i,
      name: `shard-${i}`,
      conclusion: 'failure',
    }))
    let inFlight = 0
    let peak = 0
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.endsWith('/access_tokens')) return Response.json({ token: 'ghs_minted' })
      if (url.includes('/actions/runs?head_sha')) {
        return Response.json({ workflow_runs: [{ id: 1, conclusion: 'failure' }] })
      }
      if (url.includes('/actions/runs/1/jobs')) return Response.json({ jobs })
      if (url.includes('/logs')) {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight -= 1
        return new Response(`${'noise\n'.repeat(100_000)}the end ${url}`, {
          headers: { 'content-type': 'text/plain' },
        })
      }
      throw new Error(`unexpected ${init?.method ?? 'GET'} ${url}`)
    }
    const client = createGitHubClient(config, fetchImpl)

    const logs = await client.failedJobLogs({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      headSha: 'deadbeef',
    })

    assert.ok(peak <= 4, `peak concurrency ${peak}`)
    assert.ok(peak > 1, 'downloads still overlap')
    const sections = logs.split('\n\n')
    assert.equal(sections.length, 10)
    assert.ok(sections.every((section) => section.length <= 200_000 + 40))
    // Order follows the job list, and the end of every log survives.
    assert.match(String(sections[0]), /^=== job: shard-0 ===/)
    assert.match(String(sections[9]), /the end .*\/jobs\/109\/logs$/)
  })

  it('reports a 405 error when a pull request is not mergeable', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      'GET /pulls/7': ourPr(),
      'PUT /pulls/7/merge': new Response(
        JSON.stringify({ message: 'Pull Request is not mergeable' }),
        {
          status: 405,
          headers: { 'content-type': 'application/json' },
        },
      ),
    })
    const client = createGitHubClient(config, fetchImpl)

    await assert.rejects(
      client.mergePullRequest({
        installationId: '99',
        owner: 'acme',
        name: 'eval',
        prNumber: 7,
        headRef: 'adamant/run-1',
        headSha: tested,
        commitTitle: 'title',
      }),
      (error: unknown) => {
        assert.ok(error instanceof GitHubApiError)
        assert.equal(error.status, 405)
        assert.match(error.message, /GitHub PUT \/repos\/acme\/eval\/pulls\/7\/merge failed: 405/)
        return true
      },
    )
  })

  it('reports a 409 error when a pull request merge conflicts', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      'GET /pulls/7': ourPr(),
      'PUT /pulls/7/merge': new Response(JSON.stringify({ message: 'Head branch was modified' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }),
    })
    const client = createGitHubClient(config, fetchImpl)

    await assert.rejects(
      client.mergePullRequest({
        installationId: '99',
        owner: 'acme',
        name: 'eval',
        prNumber: 7,
        headRef: 'adamant/run-1',
        headSha: tested,
        commitTitle: 'title',
      }),
      (error: unknown) => {
        assert.ok(error instanceof GitHubApiError)
        assert.equal(error.status, 409)
        assert.match(error.message, /GitHub PUT \/repos\/acme\/eval\/pulls\/7\/merge failed: 409/)
        return true
      },
    )
  })

  it('returns the mergeable flag from the pull request state', async () => {
    for (const [mergeable, expected] of [
      [true, true],
      [false, false],
    ] as const) {
      const { fetchImpl } = stubFetch({
        '/access_tokens': { token: 'ghs_minted' },
        'GET /pulls/7': ourPr({ mergeable }),
      })
      const client = createGitHubClient(config, fetchImpl)

      const state = await client.pullRequestState({
        installationId: '99',
        owner: 'acme',
        name: 'eval',
        prNumber: 7,
      })

      assert.equal(state.mergeable, expected)
    }
  })

  it('treats an absent mergeable flag as unknown and fails closed', async () => {
    const { fetchImpl } = stubFetch({
      '/access_tokens': { token: 'ghs_minted' },
      'GET /pulls/7': ourPr(),
    })
    const client = createGitHubClient(config, fetchImpl)

    const state = await client.pullRequestState({
      installationId: '99',
      owner: 'acme',
      name: 'eval',
      prNumber: 7,
    })

    assert.equal(state.mergeable, null)
  })
})

describe('GitHub App configuration', () => {
  it('is null when the worker has no app credentials, so callers fail closed', () => {
    assert.equal(readGitHubAppConfig({}), null)
    assert.equal(readGitHubAppConfig({ GITHUB_APP_ID: '1' }), null)
  })

  it('names a fingerprint pasted where the private key belongs', () => {
    assert.match(String(privateKeyProblem('SHA256:mbzKIabcdef')), /fingerprint, not the key/)
    assert.match(String(privateKeyProblem('not a key')), /not a PEM private key/)
    assert.equal(privateKeyProblem(privateKey), null)
  })

  it('fails a token request with that reason instead of an OpenSSL code', async () => {
    const client = createGitHubClient(
      { appId: '1', privateKey: 'SHA256:mbzKIabcdef' },
      async () => {
        throw new Error('no request should be sent')
      },
    )
    await assert.rejects(client.installationToken('9'), /fingerprint, not the key/)
  })

  it('restores newlines in a single-line private key', () => {
    const resolved = readGitHubAppConfig({
      GITHUB_APP_ID: '1',
      GITHUB_APP_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
    })

    assert.match(String(resolved?.privateKey), /BEGIN PRIVATE KEY-----\nabc\n-----END/)
  })

  it('reads optional GITHUB_APP_SLUG and GITHUB_APP_BOT_USER_ID when configured', () => {
    const resolved = readGitHubAppConfig({
      GITHUB_APP_ID: '1',
      GITHUB_APP_PRIVATE_KEY: privateKey,
      GITHUB_APP_SLUG: 'adamant-ci',
      GITHUB_APP_BOT_USER_ID: '77777',
    })

    assert.equal(resolved?.appSlug, 'adamant-ci')
    assert.equal(resolved?.botUserId, '77777')
  })
})
