import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  cancelScan,
  createScanCache,
  readScan,
  sameScanPath,
  startScan,
  type ScanFolder,
  type ScanHost,
} from '../../apps/desktop/src/main/performance-scan-reader.mts'

const REPO = '00000000-0000-4000-8000-000000000001'
const SCAN = '00000000-0000-4000-8000-0000000000a1'
const NEW_SCAN = '00000000-0000-4000-8000-0000000000a2'
const TASK = (n: number) => `00000000-0000-4000-8000-0000000000b${String(n)}`
const HEAD = 'c'.repeat(40)

const folder: ScanFolder = { folder: 'C:/code/widgets', root: 'C:/code/widgets', headSha: HEAD }

describe('scan folder identity', () => {
  it('treats Windows spellings of one folder as the same folder', () => {
    assert.equal(sameScanPath('C:/Code/App', 'c:\\code\\app\\', 'win32'), true)
    assert.equal(sameScanPath('C:/Code/App', 'c:\\code\\app\\'), true)
    assert.equal(sameScanPath('\\\\?\\C:\\repo', 'C:\\repo', 'win32'), true)
    assert.equal(sameScanPath('\\\\?\\C:\\repo', 'C:\\repo'), true)
    assert.equal(sameScanPath('\\\\?\\UNC\\Server\\share\\repo', '\\\\server\\share\\repo'), true)
    assert.equal(sameScanPath('C:/code/foo/../widgets', 'C:\\code\\widgets'), true)
    assert.equal(sameScanPath('C:/repo', 'C:/repo-other', 'win32'), false)
    assert.equal(sameScanPath('C:/repo', 'C:/repo-other'), false)
    assert.equal(sameScanPath('/Users/a', '/users/a', 'darwin'), false)
  })
})

const report = JSON.stringify({
  findings: [
    {
      title: 'Query per row',
      impact: 'medium',
      category: 'database',
      file: 'server/api/services/runStore.ts',
      line: 120,
      evidence: 'Loads each run in its own query inside a loop.',
      fix: 'Load them in one query with inArray.',
      effort: 'small',
    },
  ],
})

function task(n: number, name: string, status: string, output: unknown = null) {
  return {
    id: TASK(n),
    runId: SCAN,
    name,
    harness: 'deepagents',
    status,
    attempt: 1,
    error: null,
    output,
  }
}

/**
 * A host that answers like the real one and records each request's method: each is a round trip
 * to Postgres (Neon) through the host, which is what made the panel slow.
 */
function fakeHost(
  options: {
    repositories?: Array<{ id: string; path: string }>
    latest?: string | null
    status?: 'running' | 'succeeded'
    summary?: string
    failStartOnce?: boolean
    startError?: string
    forgotten?: string
  } = {},
) {
  const methods: string[] = []
  let failStart = options.failStartOnce ?? false
  const repositories = options.repositories ?? [{ id: REPO, path: folder.folder }]
  const host: ScanHost = {
    request: async (request) => {
      const { method } = request as { method: string }
      methods.push(method)
      switch (method) {
        case 'repositories':
          return repositories.map((repo) => ({ ...repo, maxAgents: 2, paused: false }))
        case 'register':
          return { id: REPO, path: folder.folder, maxAgents: 2, paused: false }
        case 'latestWorkflow':
          return options.latest === undefined || options.latest === null
            ? null
            : { id: options.latest, repositoryId: REPO, baseSha: HEAD, status: 'succeeded' }
        case 'start':
          if (failStart) {
            failStart = false
            throw new Error(options.startError ?? 'Repository not found')
          }
          return { id: NEW_SCAN, repositoryId: REPO, baseSha: HEAD, status: 'running' }
        case 'cancel':
          return { cancelled: true }
        case 'summary': {
          if ((request as { runId: string }).runId === options.forgotten) {
            throw new Error('Workflow not found')
          }
          const status = options.status ?? 'succeeded'
          return {
            workflow: { id: SCAN, repositoryId: REPO, baseSha: HEAD, status },
            tasks: [
              task(1, 'perf-hot-paths', 'succeeded'),
              task(2, 'perf-io', 'succeeded'),
              status === 'succeeded'
                ? task(3, 'perf-ranker', 'succeeded', {
                    summary: options.summary ?? report,
                    patch: '',
                  })
                : task(3, 'perf-ranker', 'running'),
            ],
            startedAt: 1_000,
            finishedAt: 9_000,
          }
        }
        default:
          throw new Error(`unexpected host request: ${method}`)
      }
    },
  }
  return { host, methods }
}

describe('performance scan reader', () => {
  it('opens a scanned folder in three host requests, then one', async () => {
    const { host, methods } = fakeHost({ latest: SCAN })
    const cache = createScanCache()

    const scan = await readScan(host, cache, folder)

    // Before: repositories, workflows, then a snapshot (with all its events) of each workflow
    // until the scan, then one more: up to 28 requests, each three queries in a row.
    assert.deepEqual(methods, ['repositories', 'latestWorkflow', 'summary'])
    assert.equal(scan.state, 'succeeded')
    assert.equal(scan.runId, SCAN)
    assert.deepEqual(
      scan.findings.map((finding) => finding.title),
      ['Query per row'],
    )
    assert.equal(scan.startedAt, 1_000)
    assert.equal(scan.finishedAt, 9_000)
    assert.deepEqual(
      scan.agents.map((agent) => agent.name),
      ['perf-hot-paths', 'perf-io', 'perf-ranker'],
    )

    methods.length = 0
    await readScan(host, cache, folder)
    assert.deepEqual(methods, ['summary'])
  })

  it('answers a folder that was never scanned in one request after the first visit', async () => {
    const { host, methods } = fakeHost({ latest: null })
    const cache = createScanCache()

    assert.equal((await readScan(host, cache, folder)).state, 'none')
    assert.deepEqual(methods, ['repositories', 'latestWorkflow'])

    methods.length = 0
    assert.equal((await readScan(host, cache, folder)).state, 'none')
    assert.deepEqual(methods, ['latestWorkflow'])
  })

  it('finds the folder by its real path too, and says none for one the host does not know', async () => {
    const linked = { ...folder, folder: 'C:/link/widgets' }
    const known = fakeHost({ latest: SCAN })
    assert.equal((await readScan(known.host, createScanCache(), linked)).state, 'succeeded')

    const unknown = fakeHost({ repositories: [] })
    assert.equal((await readScan(unknown.host, createScanCache(), folder)).state, 'none')
    assert.deepEqual(unknown.methods, ['repositories'])
  })

  it('finds a registered folder when only the Windows spelling differs', async () => {
    const saved = fakeHost({
      latest: SCAN,
      repositories: [{ id: REPO, path: 'C:\\code\\Widgets\\' }],
    })
    const spelled: ScanFolder = {
      folder: 'c:/code/widgets',
      root: '\\\\?\\C:\\code\\widgets',
      headSha: HEAD,
    }
    assert.equal((await readScan(saved.host, createScanCache(), spelled)).state, 'succeeded')

    const other = fakeHost({
      latest: SCAN,
      repositories: [{ id: REPO, path: 'C:\\code\\widgets-other' }],
    })
    assert.equal((await readScan(other.host, createScanCache(), spelled)).state, 'none')
  })

  it('starts a scan when git cannot read HEAD', async () => {
    const { host } = fakeHost({ repositories: [], status: 'running' })
    const requests: unknown[] = []
    const recording: ScanHost = {
      request: async (request) => {
        requests.push(request)
        return host.request(request)
      },
    }
    const scan = await startScan(recording, createScanCache(), { ...folder, headSha: null })
    assert.equal(scan.headSha, null)
    assert.notEqual(scan.state, 'none')
    const start = requests.find(
      (request) => (request as { method: string }).method === 'start',
    ) as {
      input: { idempotencyKey: string }
    }
    assert.match(start.input.idempotencyKey, /^perf:head:\d+$/)
  })

  it('leaves finishedAt empty while the scan runs', async () => {
    const { host } = fakeHost({ latest: SCAN, status: 'running' })
    const scan = await readScan(host, createScanCache(), folder)
    assert.equal(scan.state, 'running')
    assert.equal(scan.finishedAt, null)
    assert.deepEqual(scan.findings, [])
    assert.equal(scan.error, null)
  })

  it('reads a finished report wrapped in prose, and does not call an unreadable one a clean scan', async () => {
    const wrapped = `I looked at {cpu} costs.\n${report}\nSee {the hot path}.`
    const readable = await readScan(
      fakeHost({ latest: SCAN, summary: wrapped }).host,
      createScanCache(),
      folder,
    )
    assert.equal(readable.state, 'succeeded')
    assert.equal(readable.error, null)
    assert.deepEqual(
      readable.findings.map((finding) => finding.title),
      ['Query per row'],
    )

    const unreadable = await readScan(
      fakeHost({ latest: SCAN, summary: 'I looked at {cpu} and found nothing to report' }).host,
      createScanCache(),
      folder,
    )
    assert.equal(unreadable.state, 'failed')
    assert.deepEqual(unreadable.findings, [])
    assert.match(unreadable.error ?? '', /without a report/)
  })

  it('does not keep showing a remembered scan after a start that may have committed', async () => {
    const { host, methods } = fakeHost({
      latest: NEW_SCAN,
      failStartOnce: true,
      startError: 'Repository host request timed out',
    })
    const cache = createScanCache()
    cache.repositoryIds.set(folder.folder, REPO)
    cache.latestRun.set(folder.folder, SCAN)

    await assert.rejects(startScan(host, cache, folder), /timed out/)
    assert.deepEqual(methods, ['summary', 'start'])

    methods.length = 0
    const scan = await readScan(host, cache, folder)
    assert.equal(scan.runId, NEW_SCAN)
    assert.deepEqual(methods, ['latestWorkflow', 'summary'])
  })

  it('registers an unknown folder, starts a perf: keyed scan and reads only it afterwards', async () => {
    const { host, methods } = fakeHost({ repositories: [] })
    const cache = createScanCache()
    const requests: unknown[] = []
    const recording: ScanHost = {
      request: async (request) => {
        requests.push(request)
        return host.request(request)
      },
    }

    const scan = await startScan(recording, cache, folder)

    assert.deepEqual(methods, ['repositories', 'repositories', 'register', 'start', 'summary'])
    const start = requests.find(
      (request) => (request as { method: string }).method === 'start',
    ) as {
      input: { idempotencyKey: string }
    }
    assert.match(start.input.idempotencyKey, /^perf:c{12}:\d+$/)
    assert.equal(scan.runId, NEW_SCAN)

    methods.length = 0
    await readScan(host, cache, folder)
    assert.deepEqual(methods, ['summary'])
  })

  it('looks the repository up again when the host forgot the one it remembered', async () => {
    const { host, methods } = fakeHost({ latest: null, failStartOnce: true })
    const cache = createScanCache()
    cache.repositoryIds.set(folder.folder, '00000000-0000-4000-8000-0000000000ff')

    const scan = await startScan(host, cache, folder)

    assert.equal(scan.runId, NEW_SCAN)
    assert.deepEqual(methods, ['latestWorkflow', 'start', 'repositories', 'start', 'summary'])
    assert.equal(cache.repositoryIds.get(folder.folder), REPO)
  })

  it('does not start a second scan when a start fails for another reason', async () => {
    const { host, methods } = fakeHost({
      latest: null,
      failStartOnce: true,
      startError: 'Repository host request timed out',
    })
    const cache = createScanCache()
    cache.repositoryIds.set(folder.folder, REPO)

    await assert.rejects(startScan(host, cache, folder), /timed out/)
    assert.deepEqual(methods, ['latestWorkflow', 'start'])
  })

  it('finds the scan again when the host forgot the one it remembered', async () => {
    const forgotten = '00000000-0000-4000-8000-0000000000ee'
    const { host, methods } = fakeHost({ latest: SCAN, forgotten })
    const cache = createScanCache()
    cache.repositoryIds.set(folder.folder, REPO)
    cache.latestRun.set(folder.folder, forgotten)

    const scan = await readScan(host, cache, folder)

    assert.equal(scan.runId, SCAN)
    assert.deepEqual(methods, ['summary', 'repositories', 'latestWorkflow', 'summary'])
    assert.equal(cache.latestRun.get(folder.folder), SCAN)
  })

  it('cancels a running scan and reads it once more', async () => {
    const { host, methods } = fakeHost({ latest: SCAN, status: 'running' })
    const cache = createScanCache()
    await cancelScan(host, cache, folder)
    assert.deepEqual(methods, ['repositories', 'latestWorkflow', 'summary', 'cancel', 'summary'])
  })
})

describe('a repository the host forgot', () => {
  it('looks the folder up again when latestWorkflow no longer knows the cached repository', async () => {
    const cache = createScanCache()
    cache.repositoryIds.set(folder.folder, '00000000-0000-4000-8000-0000000000ee')
    let latestCalls = 0
    const host: ScanHost = {
      request: async (request) => {
        const { method, repositoryId } = request as { method: string; repositoryId?: string }
        if (method === 'repositories') return []
        if (method === 'latestWorkflow') {
          latestCalls += 1
          if (repositoryId === '00000000-0000-4000-8000-0000000000ee')
            throw new Error('Repository not found')
        }
        throw new Error(`unexpected ${method}`)
      },
    }
    const scan = await readScan(host, cache, folder)
    assert.equal(scan.state, 'none')
    assert.equal(latestCalls, 1)
    assert.equal(cache.repositoryIds.has(folder.folder), false)
  })
})
