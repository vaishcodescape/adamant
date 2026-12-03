// White-box contract tests for the desktop API client (apps/desktop/src/main/api-client.ts):
// every call is checked for the method, path, headers and body it sends, and every failure
// for the error the person sees. Electron and the session store are replaced; fetch is mocked.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it, type TestContext } from 'node:test'

const CLIENT = new URL('../../apps/desktop/src/main/api-client.ts', import.meta.url).href

interface Sent {
  method: string
  url: URL
  headers: Record<string, string>
  body: unknown
}

type Reply = Response | Error | ((sent: Sent) => Response | Error)

let loads = 0

/** The value, failing the test when it is missing. */
function must<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined, 'expected a value')
  return value
}

/** A fresh copy of the client (its session and request guard are module state). */
async function load(t: TestContext, replies: Reply[], options: { token?: string | null } = {}) {
  const token = options.token === undefined ? 'session-token' : options.token
  const broadcasts: unknown[] = []
  const cleared: string[] = []
  const opened: string[] = []
  const id = ++loads
  const g = globalThis as { __apiTest?: Record<number, unknown> }
  g.__apiTest = { ...g.__apiTest, [id]: { token, broadcasts, cleared, opened } }
  // Each copy gets its own stub modules (a data: URL is cached by its text), so state never leaks.
  const state = `const s = globalThis.__apiTest[${id}];`
  const electron = [
    state,
    'export const BrowserWindow = { getAllWindows: () => [{ webContents: { send: (_c, v) => s.broadcasts.push(v) } }] };',
    'export const shell = { openExternal: async (url) => { s.opened.push(url) } };',
  ].join('\n')
  const session = [
    state,
    'export const loadToken = async () => s.token;',
    'export const saveToken = async (next) => { s.token = next };',
    'export const clearToken = async () => { s.cleared.push(s.token); s.token = null };',
  ].join('\n')
  const url = `${CLIENT}?contract=${id}`
  const hook = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === url) {
        const stub = name === 'electron' ? electron : name === './session-store' ? session : null
        if (stub)
          return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
        if (name.endsWith('.mjs')) return next(name.replace(/\.mjs$/, '.mts'), context)
      }
      return next(name, context)
    },
  })
  t.after(() => hook.deregister())
  const sent: Sent[] = []
  const queue = [...replies]
  t.mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit = {}) => {
    const request: Sent = {
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    sent.push(request)
    const next = queue.shift()
    if (next === undefined) throw new Error(`unexpected request ${request.method} ${request.url}`)
    const reply = typeof next === 'function' ? next(request) : next
    if (reply instanceof Error) throw reply
    return reply
  })
  const api = await import(url)
  return { api, sent, broadcasts, cleared, opened }
}

const ok = (body: unknown, status = 200) => Response.json(body, { status })
const fail = (status: number, body: unknown = {}) => Response.json(body, { status })
const RUN = {
  id: 'run-1',
  repositoryId: 'repo-1',
  status: 'queued',
  sourceSha: 'a'.repeat(40),
  targetBranch: 'main',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

describe('API client: requests it sends', () => {
  it('sends the session token, JSON content type and body on a write', async (t) => {
    const { api, sent } = await load(t, [() => new Response(null, { status: 204 })])
    await api.saveCursorKey('cursor-key')
    const [request] = sent
    assert.equal(request?.method, 'PUT')
    assert.equal(request?.url.pathname, '/providers/cursor')
    assert.equal(request?.headers.Authorization, 'Bearer session-token')
    assert.equal(request?.headers['Content-Type'], 'application/json')
    assert.equal(request?.headers.Accept, 'application/json')
    assert.deepEqual(request?.body, { apiKey: 'cursor-key' })
  })

  it('maps each provider call to its route and method', async (t) => {
    const empty = () => new Response(null, { status: 204 })
    const { api, sent } = await load(
      t,
      Array.from({ length: 6 }, () => empty),
    )
    await api.removeCursorKey()
    await api.saveCodexLogin({ accessToken: 'at', accountId: 'acct', model: 'gpt-test' })
    await api.removeCodexLogin()
    await api.saveClaudeToken('claude-token')
    await api.removeClaudeToken()
    await api.setLocalRunKind('run/1')
    assert.deepEqual(
      sent.map((s) => `${s.method} ${s.url.pathname}`),
      [
        'DELETE /providers/cursor',
        'PUT /providers/codex',
        'DELETE /providers/codex',
        'PUT /providers/claude',
        'DELETE /providers/claude',
        'POST /runs/run%2F1/kind',
      ],
    )
    assert.deepEqual(sent[1]?.body, { accessToken: 'at', accountId: 'acct', model: 'gpt-test' })
    assert.deepEqual(sent[3]?.body, { token: 'claude-token' })
    assert.deepEqual(sent[5]?.body, { kind: 'cd' })
    assert.equal(sent[0]?.body, undefined)
    assert.equal(sent[0]?.headers['Content-Type'], undefined)
  })

  it('builds the run list query only from the filters that are set', async (t) => {
    const page = () => ok({ runs: [], total: 0, limit: 25, offset: 0, hasMore: false })
    const { api, sent } = await load(t, [page, page])
    const result = await api.listRunsPage({
      status: ['failed', 'awaiting_hitl'],
      repositoryId: 'repo-1',
      q: 'lodash',
      from: '2026-12-01',
      to: '2026-12-02',
      limit: 25,
      offset: 50,
    })
    assert.deepEqual(result, { runs: [], total: 0, limit: 25, offset: 0, hasMore: false })
    assert.deepEqual(Object.fromEntries(must(sent[0]).url.searchParams), {
      includeMeta: '1',
      status: 'failed,awaiting_hitl',
      repositoryId: 'repo-1',
      q: 'lodash',
      from: '2026-12-01',
      to: '2026-12-02',
      limit: '25',
      offset: '50',
    })
    await api.listRunsPage({ status: [] })
    assert.deepEqual(Object.fromEntries(must(sent[1]).url.searchParams), { includeMeta: '1' })
  })

  it('sends a stop or resume body only when it has something to say', async (t) => {
    const run = () => ok({ run: RUN })
    const { api, sent } = await load(t, [run, run, run, run])
    await api.stopRun('run-1')
    await api.stopRun('run-1', { reason: 'not needed', expectedVersion: 3 })
    await api.resumeRun('run-1')
    await api.resumeRun('run-1', { expectedVersion: 4 })
    assert.deepEqual(
      sent.map((s) => [s.url.pathname, s.body]),
      [
        ['/runs/run-1/stop', undefined],
        ['/runs/run-1/stop', { reason: 'not needed', expectedVersion: 3 }],
        ['/runs/run-1/resume', undefined],
        ['/runs/run-1/resume', { expectedVersion: 4 }],
      ],
    )
  })

  it('moves the expected version of a review decision into If-Match', async (t) => {
    const decided = () => ok({ decisionId: 'd-1', action: 'approve', runId: 'run-1' })
    const { api, sent } = await load(t, [decided, decided])
    const result = await api.hitlDecision('run-1', { action: 'approve', expectedVersion: 7 })
    assert.equal(result.decisionId, 'd-1')
    assert.equal(sent[0]?.headers['If-Match'], '7')
    assert.deepEqual(sent[0]?.body, { action: 'approve' })
    await api.hitlDecision('run-1', { action: 'approve' })
    assert.equal(sent[1]?.headers['If-Match'], undefined)
  })

  it('refuses to create a heal for anything but a full commit SHA, before any request', async (t) => {
    const { api, sent } = await load(t, [() => ok({ run: RUN }, 201)])
    for (const sourceSha of ['abc123', 'g'.repeat(40), '', 'a'.repeat(41)]) {
      await assert.rejects(
        api.createRun({ repositoryId: 'repo-1', sourceSha }),
        /full 40-character/,
      )
    }
    assert.equal(sent.length, 0)
    await api.createRun({ repositoryId: 'repo-1', sourceSha: 'b'.repeat(40) })
    assert.match(must(must(sent[0]).headers['Idempotency-Key']), /^desktop-[0-9a-f-]{36}$/)
  })

  it('counts ingested events from the reply, or from the request when the reply has none', async (t) => {
    const { api } = await load(t, [() => ok({ ingested: 1 }), () => ok(null)])
    const events = [
      { eventType: 'agent.tool', payload: {} },
      { eventType: 'agent.tool', payload: {} },
    ]
    assert.deepEqual(await api.ingestRunEvents('run-1', events), { ingested: 1 })
    assert.deepEqual(await api.ingestRunEvents('run-1', events), { ingested: 2 })
  })
})

describe('API client: vulnerability replies', () => {
  it('keeps a known scan status and its fields', async (t) => {
    const { api, sent } = await load(t, [
      () =>
        ok({
          findings: [{ id: 'f-1' }],
          scan: { status: 'complete', scannedSha: 'abc', finishedAt: '2026-12-02', error: null },
        }),
      () => ok({ runId: 'run-9', status: 'queued' }, 201),
    ])
    const result = await api.getRepositoryVulnerabilities('repo 1')
    assert.equal(sent[0]?.url.pathname, '/repositories/repo%201/vulnerabilities')
    assert.deepEqual(result, {
      findings: [{ id: 'f-1' }],
      scan: { status: 'complete', scannedSha: 'abc', finishedAt: '2026-12-02', error: null },
    })
    assert.deepEqual(await api.fixRepositoryVulnerability('repo-1', 'f/1'), {
      runId: 'run-9',
      status: 'queued',
    })
    assert.equal(sent[1]?.method, 'POST')
    assert.equal(sent[1]?.url.pathname, '/repositories/repo-1/vulnerabilities/f%2F1/fix')
  })

  it('drops an unknown scan status and fields of the wrong type', async (t) => {
    const { api } = await load(t, [
      () => ok({ findings: 'not-a-list', scan: { status: 'exploded' } }),
      () =>
        ok({ scan: { status: 'incomplete', scannedSha: 5, finishedAt: null, error: 'osv_down' } }),
      () => ok({}),
    ])
    assert.deepEqual(await api.getRepositoryVulnerabilities('r'), { findings: [], scan: null })
    assert.deepEqual(await api.getRepositoryVulnerabilities('r'), {
      findings: [],
      scan: { status: 'incomplete', scannedSha: null, finishedAt: null, error: 'osv_down' },
    })
    assert.deepEqual(await api.getRepositoryVulnerabilities('r'), { findings: [], scan: null })
  })
})

describe('API client: failures the person sees', () => {
  it('needs a session before it sends an authenticated request', async (t) => {
    const { api, sent } = await load(t, [], { token: null })
    await assert.rejects(api.getSettings(), (error: Error & { code?: string }) => {
      assert.equal(error.code, 'unauthorized')
      assert.match(error.message, /Sign in/)
      return true
    })
    assert.equal(sent.length, 0)
  })

  it('shows the server’s own words below 500, without its addresses', async (t) => {
    const { api } = await load(t, [
      () => fail(409, { error: 'Already resolving. See http://10.0.0.5:8787/runs for details.' }),
    ])
    await assert.rejects(api.setAutoMerge(true), (error: Error & { status?: number }) => {
      assert.equal(error.status, 409)
      assert.doesNotMatch(error.message, /10\.0\.0\.5/)
      return true
    })
  })

  it('quotes only a well-formed reference for a server error', async (t) => {
    t.mock.method(console, 'error', () => {})
    const { api } = await load(t, [
      () => fail(500, { reference: 'deadbeef', error: 'stack trace here' }),
      () => fail(502, { reference: 'not a reference' }),
    ])
    await assert.rejects(api.getSettings(), (error: Error) => {
      assert.match(error.message, /Reference deadbeef/)
      assert.doesNotMatch(error.message, /stack trace/)
      return true
    })
    await assert.rejects(api.getSettings(), (error: Error) => {
      assert.doesNotMatch(error.message, /Reference/)
      return true
    })
  })

  it('reports an unreachable API and a timed-out one differently', async (t) => {
    t.mock.method(console, 'warn', () => {})
    const timeout = Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })
    const first = await load(t, [new TypeError('fetch failed')])
    await assert.rejects(first.api.getSettings(), { code: 'unreachable' })
    const second = await load(t, [timeout])
    await assert.rejects(second.api.getSettings(), { code: 'timeout' })
  })

  it('ends the session on 401 and tells every window', async (t) => {
    const { api, cleared, broadcasts } = await load(t, [() => fail(401, { error: 'expired' })])
    await assert.rejects(api.getSettings(), { status: 401 })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(cleared, ['session-token'])
    assert.deepEqual(broadcasts.at(-1), {
      state: 'signed-out',
      apiUrl: (broadcasts.at(-1) as { apiUrl: string }).apiUrl,
      error: 'Your session ended. Sign in again.',
    })
  })

  it('reads the health check as up, with a latency, or down, with a reason', async (t) => {
    t.mock.method(console, 'warn', () => {})
    const up = await load(t, [() => ok({ ok: true })])
    const health = await up.api.checkHealth()
    assert.equal(health.ok, true)
    assert.equal(typeof health.latencyMs, 'number')
    assert.equal(up.sent[0]?.headers.Authorization, undefined)
    const down = await load(t, [new TypeError('fetch failed')])
    const failed = await down.api.checkHealth()
    assert.equal(failed.ok, false)
    assert.equal(failed.latencyMs, null)
    assert.ok(failed.error && failed.error.length > 0)
  })
})

describe('API client: GitHub App install', () => {
  it('says why the App cannot be installed instead of rejecting', async (t) => {
    const { api } = await load(t, [() => fail(503, {})])
    t.mock.method(console, 'error', () => {})
    const install = await api.getGithubInstall()
    assert.equal(install.available, false)
    assert.equal(install.appSlug, null)
    assert.ok(install.reason)
  })

  it('opens only a GitHub Apps install page', async (t) => {
    const good = 'https://github.com/apps/adamant-dev/installations/new'
    const { api, opened } = await load(t, [
      () => ok({ url: good }),
      () => ok({ url: good }),
      () => ok({ url: 'https://evil.example/apps/x/installations/new' }),
    ])
    assert.deepEqual(await api.getGithubInstall(), {
      available: true,
      appSlug: 'adamant-dev',
      reason: null,
    })
    await api.openGithubInstall()
    assert.deepEqual(opened, [good])
    await assert.rejects(api.openGithubInstall())
    assert.deepEqual(opened, [good])
  })

  it('reads “not installed yet” as null and passes other failures on', async (t) => {
    t.mock.method(console, 'error', () => {})
    const { api, sent } = await load(t, [
      () => ok({ owner: 'octo', name: 'repo', defaultBranch: 'main' }),
      () => fail(404, {}),
      () => fail(500, {}),
    ])
    assert.deepEqual(await api.getGithubInstallationStatus('octo', 'repo'), {
      owner: 'octo',
      name: 'repo',
      defaultBranch: 'main',
    })
    assert.equal(sent[0]?.url.search, '?owner=octo&name=repo')
    assert.equal(await api.getGithubInstallationStatus('octo', 'repo'), null)
    await assert.rejects(api.getGithubInstallationStatus('octo', 'repo'), { status: 500 })
  })
})
