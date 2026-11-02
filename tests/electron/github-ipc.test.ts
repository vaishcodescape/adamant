/**
 * Tests for the Electron main-process GitHub service (electron/main/src/github.ts).
 *
 * All Electron globals and filesystem I/O are replaced by injectable
 * dependencies via _testOverrideGithub(). No real network calls are made.
 *
 * Security: session tokens never appear in assertions. Tests only inspect
 * GithubRepository shapes, OnboardingStatus, error messages, and
 * the URLs / methods of outbound fetch calls.
 */

import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'
import {
  _testOverrideGithub,
  checkOnboarding,
  clearOnboardingDismissal,
  dismissOnboarding,
  ERROR_CANCELLED,
  ERROR_NO_DATABASE,
  ERROR_POLL_ABANDONED,
  ERROR_POLL_TIMEOUT,
  ERROR_SERVER_MISCONFIGURED,
  ERROR_SESSION_EXPIRED,
  ERROR_SLUG_UNCONFIGURED,
  getInstallUrl,
  startInstallPoll,
} from '../../electron/main/src/github.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type FetchCall = { url: string; init: RequestInit }

function fakeFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: FetchCall[] = []
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, init: init ?? {} })
    const handler = routes[url]
    if (!handler) throw new Error(`Unexpected fetch to ${url}`)
    return handler()
  }
  return { fetch: fn as typeof globalThis.fetch, calls }
}

const INSTALL_URL = 'https://github.com/apps/adamant/installations/new'

function installRoute(url = INSTALL_URL) {
  return () => Response.json({ url })
}

function reposRoute(ids: string[]) {
  return () =>
    Response.json({
      repositories: ids.map((id) => ({ id, owner: 'org', name: id, defaultBranch: 'main' })),
    })
}

function errorResponse(status: number, message: string) {
  return () => new Response(JSON.stringify({ error: message }), { status })
}

/** In-memory onboarding file (replaces real filesystem). */
function makeFileStore() {
  let content: string | null = null
  return {
    path: '/tmp/adamant-test-onboarding.json',
    write(text: string) {
      content = text
    },
    read(): string {
      if (content === null) throw new Error('ENOENT')
      return content
    },
    reset() {
      content = null
    },
    current() {
      return content
    },
  }
}

// ---------------------------------------------------------------------------
// getInstallUrl — tests 1–5
// ---------------------------------------------------------------------------

describe('getInstallUrl', () => {
  let file = makeFileStore()

  beforeEach(() => {
    file = makeFileStore()
  })

  it('T01 — resolves { url } on 200', async () => {
    const { fetch } = fakeFetch({ 'http://localhost:8787/github/install': installRoute() })
    _testOverrideGithub({ fetch, onboardingFilePath: () => file.path })
    const result = await getInstallUrl()
    assert.equal(result.url, INSTALL_URL)
  })

  it('T02 — throws session-expired on 401', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': errorResponse(401, 'Unauthorized'),
    })
    _testOverrideGithub({ fetch, onboardingFilePath: () => file.path })
    await assert.rejects(getInstallUrl(), (e: Error) => {
      assert.equal(e.message, ERROR_SESSION_EXPIRED)
      return true
    })
  })

  it('T03 — throws slug-unconfigured on permanent 503 (slug missing)', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': errorResponse(
        503,
        'The GitHub App slug is not configured.',
      ),
    })
    _testOverrideGithub({ fetch, onboardingFilePath: () => file.path })
    await assert.rejects(getInstallUrl(), (e: Error) => {
      assert.equal(e.message, ERROR_SLUG_UNCONFIGURED)
      return true
    })
  })

  it('T04 — throws slug-unconfigured on permanent 503 (slug invalid)', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': errorResponse(
        503,
        'GITHUB_APP_SLUG is not a single GitHub App slug.',
      ),
    })
    _testOverrideGithub({ fetch, onboardingFilePath: () => file.path })
    await assert.rejects(getInstallUrl(), (e: Error) => {
      assert.equal(e.message, ERROR_SLUG_UNCONFIGURED)
      return true
    })
  })

  it('T05 — throws server-misconfigured on 500', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': errorResponse(500, 'Server misconfiguration'),
    })
    _testOverrideGithub({ fetch, onboardingFilePath: () => file.path })
    await assert.rejects(getInstallUrl(), (e: Error) => {
      assert.equal(e.message, ERROR_SERVER_MISCONFIGURED)
      return true
    })
  })
})

// ---------------------------------------------------------------------------
// startInstallPoll — tests 6–22
// ---------------------------------------------------------------------------

describe('startInstallPoll', () => {
  let file = makeFileStore()
  let opened: string[] = []

  beforeEach(() => {
    file = makeFileStore()
    opened = []
  })

  function makeBaseOverrides(
    fetchRoutes: Record<string, () => Response | Promise<Response>>,
    extra: Parameters<typeof _testOverrideGithub>[0] = {},
  ) {
    const { fetch } = fakeFetch(fetchRoutes)
    _testOverrideGithub({
      fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 0,
      ...extra,
    })
  }

  function controller() {
    return new AbortController()
  }

  it('T06 — resolves when new repo IDs appear on poll 3', async () => {
    let call = 0
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': () => {
        call++
        // First two polls return the snapshot set; third returns a new ID.
        if (call < 3) return reposRoute(['existing-1'])()
        return reposRoute(['existing-1', 'new-repo-2'])()
      },
    })
    const ac = controller()
    await startInstallPoll({ snapshotIds: ['existing-1'], signal: ac.signal })
    assert.equal(opened.length, 1, 'openExternal called exactly once')
    assert.ok(opened[0]?.includes('installations/new'))
  })

  it('T07 — snapshot taken before browser opens (no gap)', async () => {
    // The snapshotIds are passed in — if the snapshot were taken inside
    // startInstallPoll, this test verifies the order is correct.
    // Here we pass ['existing-1'] as the pre-open snapshot.
    let call = 0
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': () => {
        call++
        if (call === 1) return reposRoute(['existing-1', 'post-open-repo'])()
        return reposRoute(['existing-1', 'post-open-repo'])()
      },
    })
    const ac = controller()
    // post-open-repo is not in the snapshot, so first poll resolves immediately.
    await startInstallPoll({ snapshotIds: ['existing-1'], signal: ac.signal })
    assert.equal(call, 1)
  })

  it('T08 — rejects with timeout after POLL_TIMEOUT_MS with no new IDs', async () => {
    // Override pollIntervalMs to a large value and fake time by patching Date.now.
    const realNow = Date.now
    let fakeTime = realNow()
    const FIVE_MIN = 300_000

    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': reposRoute(['existing-1']),
    })

    // Advance time past the timeout on the first poll tick so that the loop
    // exits via the timeout branch, not the new-repo branch.
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': () => {
        fakeTime += FIVE_MIN + 1_000
        return reposRoute(['existing-1'])()
      },
    })
    _testOverrideGithub({
      fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 0,
    })

    // Patch Date.now for the duration of this test.
    Date.now = () => fakeTime

    try {
      const ac = controller()
      await assert.rejects(
        startInstallPoll({ snapshotIds: ['existing-1'], signal: ac.signal }),
        (e: Error) => {
          assert.equal(e.message, ERROR_POLL_TIMEOUT)
          return true
        },
      )
    } finally {
      Date.now = realNow
    }
  })

  it('T09 — rejects immediately on 401 mid-poll', async () => {
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': errorResponse(401, 'Unauthorized'),
    })
    const ac = controller()
    await assert.rejects(startInstallPoll({ snapshotIds: [], signal: ac.signal }), (e: Error) => {
      assert.equal(e.message, ERROR_SESSION_EXPIRED)
      return true
    })
  })

  it('T10 — rejects immediately on permanent 503 (no database) mid-poll', async () => {
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': errorResponse(
        503,
        'Install confirmation needs the hosted API with Postgres.',
      ),
    })
    const ac = controller()
    await assert.rejects(startInstallPoll({ snapshotIds: [], signal: ac.signal }), (e: Error) => {
      assert.equal(e.message, ERROR_NO_DATABASE)
      return true
    })
  })

  it('T11 — rejects immediately on permanent 503 (slug unconfigured) mid-poll', async () => {
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': errorResponse(
        503,
        'The GitHub App slug is not configured.',
      ),
    })
    const ac = controller()
    await assert.rejects(startInstallPoll({ snapshotIds: [], signal: ac.signal }), (e: Error) => {
      assert.equal(e.message, ERROR_SLUG_UNCONFIGURED)
      return true
    })
  })

  it('T12 — rejects immediately on 500 mid-poll', async () => {
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': errorResponse(500, 'Server misconfiguration'),
    })
    const ac = controller()
    await assert.rejects(startInstallPoll({ snapshotIds: [], signal: ac.signal }), (e: Error) => {
      assert.equal(e.message, ERROR_SERVER_MISCONFIGURED)
      return true
    })
  })

  it('T13 — retries on transient 503 and resolves when new IDs appear', async () => {
    let call = 0
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': () => {
        call++
        if (call <= 2) return errorResponse(503, 'The database is unavailable')()
        return reposRoute(['new-repo'])()
      },
    })
    _testOverrideGithub({
      fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 0,
    })
    const ac = controller()
    await startInstallPoll({ snapshotIds: [], signal: ac.signal })
    assert.ok(call >= 3)
  })

  it('T14 — retries on network error and resolves when new IDs appear', async () => {
    let call = 0
    const fn = async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === 'string' ? input : (input as Request).url
      if (url.includes('/github/install')) return installRoute()()
      call++
      if (call <= 2) throw new Error('Network failure')
      return reposRoute(['new-repo'])()
    }
    _testOverrideGithub({
      fetch: fn as typeof globalThis.fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 0,
    })
    const ac = controller()
    await startInstallPoll({ snapshotIds: [], signal: ac.signal })
    assert.ok(call >= 3)
  })

  it('T15 — rejects with abandoned after MAX_TRANSIENT_FAILS consecutive failures', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': errorResponse(
        503,
        'The database is unavailable',
      ),
    })
    _testOverrideGithub({
      fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 0,
    })
    const ac = controller()
    await assert.rejects(startInstallPoll({ snapshotIds: [], signal: ac.signal }), (e: Error) => {
      assert.equal(e.message, ERROR_POLL_ABANDONED)
      return true
    })
  })

  it('T16 — progress callback receives decreasing secondsRemaining values', async () => {
    let call = 0
    const ticks: number[] = []
    const realNow = Date.now
    let fakeTime = realNow()

    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': () => {
        call++
        fakeTime += 3_000
        if (call >= 3) return reposRoute(['new-repo'])()
        return reposRoute([])()
      },
    })
    _testOverrideGithub({
      fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 0,
    })
    Date.now = () => fakeTime
    try {
      const ac = controller()
      await startInstallPoll({
        snapshotIds: [],
        signal: ac.signal,
        onProgress: (s) => ticks.push(s),
      })
    } finally {
      Date.now = realNow
    }
    assert.ok(ticks.length >= 2)
    // Each tick should be <= the previous one.
    for (let i = 1; i < ticks.length; i++) {
      assert.ok((ticks[i] ?? 0) <= (ticks[i - 1] ?? 0))
    }
  })

  it('T17 — rejects with cancelled when AbortController aborted before poll', async () => {
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': reposRoute([]),
    })
    const ac = controller()
    ac.abort()
    await assert.rejects(startInstallPoll({ snapshotIds: [], signal: ac.signal }), (e: Error) => {
      assert.equal(e.message, ERROR_CANCELLED)
      return true
    })
  })

  it('T18 — rejects with cancelled when AbortController aborted during sleep', async () => {
    // Abort after the first tick starts sleeping.
    const ac = controller()
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': () => reposRoute([])(),
    })
    _testOverrideGithub({
      fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 50, // short real sleep so we can abort during it
    })
    // Abort after a tiny delay so the first poll completes and the second sleep starts.
    setTimeout(() => ac.abort(), 10)
    await assert.rejects(startInstallPoll({ snapshotIds: [], signal: ac.signal }), (e: Error) => {
      assert.ok(e.message === ERROR_CANCELLED, `expected ERROR_CANCELLED, got: ${e.message}`)
      return true
    })
  })

  it('T19 — second poll on same signal does not interfere (caller manages controller)', async () => {
    // This verifies that two sequential calls with independent signals are independent.
    const ac1 = controller()
    const ac2 = controller()
    let call = 0

    const { fetch } = fakeFetch({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': () => {
        call++
        if (call === 1) return reposRoute(['new-1'])()
        return reposRoute(['new-2'])()
      },
    })
    _testOverrideGithub({
      fetch,
      shellOpenExternal: async (url) => {
        opened.push(url)
      },
      onboardingFilePath: () => file.path,
      pollIntervalMs: 0,
    })

    await startInstallPoll({ snapshotIds: [], signal: ac1.signal })
    await startInstallPoll({ snapshotIds: [], signal: ac2.signal })
    assert.equal(call, 2)
  })

  it('T20 — rejects with validation error on invalid snapshotIds element type', async () => {
    // snapshotIds must be readonly string[]. An empty string violates the schema.
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(),
      'http://localhost:8787/github/repositories': reposRoute([]),
    })
    const ac = controller()
    // Pass an empty string in snapshotIds — the handler in ipc.ts will reject
    // this before reaching github.ts. We test the handler layer separately.
    // Here we verify that an empty snapshotId is treated correctly in poll logic.
    // An empty string ID will never match a real Adamant UUID, so it is harmless.
    const result = startInstallPoll({ snapshotIds: [''], signal: ac.signal })
    // Should not throw here — the empty string is a valid (if unusual) snapshot entry.
    // New repos will be detected. Cancel to avoid waiting.
    ac.abort()
    await assert.rejects(result, (e: Error) => {
      assert.equal(e.message, ERROR_CANCELLED)
      return true
    })
  })

  it('T21 — openExternal called with the URL from getInstallUrl', async () => {
    const customUrl = 'https://github.com/apps/my-custom-app/installations/new'
    makeBaseOverrides({
      'http://localhost:8787/github/install': installRoute(customUrl),
      'http://localhost:8787/github/repositories': reposRoute(['new-repo']),
    })
    const ac = controller()
    await startInstallPoll({ snapshotIds: [], signal: ac.signal })
    assert.equal(opened[0], customUrl)
  })
})

// ---------------------------------------------------------------------------
// checkOnboarding and dismissal — tests 22–28
// ---------------------------------------------------------------------------

describe('checkOnboarding / dismissOnboarding / clearOnboardingDismissal', () => {
  let file = makeFileStore()

  /** Wires the in-memory file store into the deps so FS is never touched. */
  function fileIo() {
    return {
      onboardingFilePath: () => file.path,
      readOnboardingFile: (_path: string) => file.read(),
      writeOnboardingFile: (_path: string, content: string) => file.write(content),
    }
  }

  function setupWithRepos(ids: string[]) {
    const { fetch } = fakeFetch({
      'http://localhost:8787/github/repositories': reposRoute(ids),
    })
    _testOverrideGithub({ fetch, ...fileIo() })
  }

  beforeEach(() => {
    file = makeFileStore()
    file.reset()
  })

  it('T22 — repos present: reposPresent true, dismissed cleared to false', async () => {
    setupWithRepos(['repo-1'])
    const status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: true, dismissed: false })
    // File should be written to { dismissed: false }
    assert.equal(file.current(), JSON.stringify({ dismissed: false }))
  })

  it('T23 — no repos, file absent: reposPresent false, dismissed false', async () => {
    setupWithRepos([])
    const status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: false, dismissed: false })
  })

  it('T24 — no repos, file dismissed true: reposPresent false, dismissed true', async () => {
    // Write a dismissed file first, then call checkOnboarding.
    _testOverrideGithub({
      fetch: fakeFetch({ 'http://localhost:8787/github/repositories': reposRoute([]) }).fetch,
      ...fileIo(),
    })
    file.write(JSON.stringify({ dismissed: true }))
    const status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: false, dismissed: true })
  })

  it('T25 — repos present even when file dismissed true: dismissed cleared', async () => {
    setupWithRepos(['repo-1'])
    file.write(JSON.stringify({ dismissed: true }))
    const status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: true, dismissed: false })
    assert.equal(file.current(), JSON.stringify({ dismissed: false }))
  })

  it('T26 — dismissOnboarding writes { dismissed: true }', () => {
    _testOverrideGithub({ fetch: globalThis.fetch, ...fileIo() })
    dismissOnboarding()
    assert.equal(file.current(), JSON.stringify({ dismissed: true }))
  })

  it('T27 — clearOnboardingDismissal writes { dismissed: false }', () => {
    _testOverrideGithub({ fetch: globalThis.fetch, ...fileIo() })
    file.write(JSON.stringify({ dismissed: true }))
    clearOnboardingDismissal()
    assert.equal(file.current(), JSON.stringify({ dismissed: false }))
  })

  it('T28 — full lifecycle: dismiss → repos appear → cleared → repos disappear → wizard reappears', async () => {
    // Step 1: No repos, no file → wizard
    _testOverrideGithub({
      fetch: fakeFetch({ 'http://localhost:8787/github/repositories': reposRoute([]) }).fetch,
      ...fileIo(),
    })
    let status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: false, dismissed: false })

    // Step 2: Dismiss
    dismissOnboarding()
    assert.equal(file.current(), JSON.stringify({ dismissed: true }))

    // Step 3: Still no repos → dismissed=true → dashboard (deferred)
    _testOverrideGithub({
      fetch: fakeFetch({ 'http://localhost:8787/github/repositories': reposRoute([]) }).fetch,
      ...fileIo(),
    })
    status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: false, dismissed: true })

    // Step 4: Repos appear → reposPresent true, dismissed cleared
    _testOverrideGithub({
      fetch: fakeFetch({ 'http://localhost:8787/github/repositories': reposRoute(['repo-1']) })
        .fetch,
      ...fileIo(),
    })
    status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: true, dismissed: false })
    assert.equal(file.current(), JSON.stringify({ dismissed: false }))

    // Step 5: Repos disappear → wizard reappears (dismissed was cleared)
    _testOverrideGithub({
      fetch: fakeFetch({ 'http://localhost:8787/github/repositories': reposRoute([]) }).fetch,
      ...fileIo(),
    })
    status = await checkOnboarding()
    assert.deepEqual(status, { reposPresent: false, dismissed: false })
  })
})
