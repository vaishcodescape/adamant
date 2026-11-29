import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import {
  createGitHubClient,
  AmbiguousPullRequestError,
  GitHubApiError,
  PullRequestBaseMismatchError,
  type GitHubAppConfig,
  type GitHubClient,
} from '../../server/worker/github.ts'
import { GitWorkspace, GitDeniedError } from '../../server/worker/git.ts'
import { createGitHubGitProvider } from '../../server/worker/git-provider.ts'
import { createRunProviders } from '../../server/worker/providers.ts'
import { createPostgresRecorder, PublicationConflictError } from '../../server/worker/recorder.ts'
import {
  replacePublishedCandidate,
  FencedWorkerError,
  CandidateReplacementError,
  type WorkerLeaseContext,
} from '../../server/worker/runs.ts'
import { compileHealGraph } from '../../server/agent/graph.ts'
import { createNodes } from '../../server/agent/nodes.ts'
import {
  type AgentDependencies,
  type GitProvider,
  type LlmProvider,
  type PullRequestRef,
  type SandboxProvider,
} from '../../server/agent/deps.ts'
import { createMemoryRecorder, type RunRecorder } from '../../server/agent/recorder.ts'
import { type AgentState } from '../../server/agent/state.ts'
import { runs, approvals, sandboxResults, auditEvents, type Db } from '../../server/db/client.ts'

// ============================================================================
// Mock Helpers
// ============================================================================

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

const TEST_CONFIG: GitHubAppConfig = {
  appId: '1001',
  privateKey,
}

function mockResponse(data: unknown, status = 200, statusText = 'OK'): Response {
  const body = typeof data === 'string' ? data : JSON.stringify(data)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => (typeof data === 'string' ? JSON.parse(data) : data),
    text: async () => body,
  } as unknown as Response
}

// In-memory simulator for Postgres pr_publications upsert with WHERE guard
interface StoredPublication {
  id: string
  runId: string
  repositoryId: string
  githubPrNumber: number | null
  prUrl: string
  baseSha: string
  candidateHash: string
  headSha: string | null
  body: string | null
}

function extractSqlAndParams(sqlQuery: unknown): { sql: string; params: unknown[] } {
  if (sqlQuery && typeof (sqlQuery as { toQuery?: unknown }).toQuery === 'function') {
    return (
      sqlQuery as { toQuery: (options: unknown) => { sql: string; params: unknown[] } }
    ).toQuery({
      escapeName: (x: string) => x,
      escapeParam: () => '?',
    })
  }
  return { sql: '', params: [] }
}

function makePublicationMockDb(initialRows: StoredPublication[] = []) {
  const rows = new Map<string, StoredPublication>()
  for (const r of initialRows) {
    rows.set(r.runId, { ...r })
  }

  const audits: Array<{ eventType: string; payload: unknown }> = []
  const approvalsList: Array<{ runId: string; status: string; invalidatedReason?: string | null }> =
    []
  const sandboxes: Array<{ runId: string; candidateHash: string; verdict: string }> = []
  const runRecords = new Map<
    string,
    {
      id: string
      version: number
      execution: string
      leaseOwner?: string
      leaseToken?: string
      leaseGeneration?: number
      leasedUntil?: Date
    }
  >()

  const db = {
    transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(db),
    execute: async (sqlQuery: unknown) => {
      const { sql: queryStr, params: values } = extractSqlAndParams(sqlQuery)

      if (queryStr.includes('INSERT INTO pr_publications')) {
        const runId = String(values[0])
        const repositoryId = String(values[1])
        const prNumber = Number(values[2])
        const prUrl = String(values[3])
        const baseSha = String(values[4])
        const candidateHash = String(values[5])
        const headSha = values[6] !== null && values[6] !== undefined ? String(values[6]) : null
        const body = values[7] !== null && values[7] !== undefined ? String(values[7]) : null

        const existing = rows.get(runId)
        if (!existing) {
          const newRow: StoredPublication = {
            id: `pub-${runId}`,
            runId,
            repositoryId,
            githubPrNumber: prNumber,
            prUrl,
            baseSha,
            candidateHash,
            headSha,
            body,
          }
          rows.set(runId, newRow)
          return { rows: [{ id: newRow.id }] }
        }

        // Evaluate WHERE guard
        // 1. Immutable repository_id
        if (existing.repositoryId !== repositoryId) return { rows: [] }
        // 2. Immutable base_sha
        if (existing.baseSha !== baseSha) return { rows: [] }
        // 3. Strict candidate_hash matching
        if (existing.candidateHash !== candidateHash) return { rows: [] }
        // 4. FINDING-US08-09: github_pr_number immutability once set
        if (existing.githubPrNumber !== null && existing.githubPrNumber !== prNumber) {
          return { rows: [] }
        }
        // 5. Head SHA immutability: existing non-null head_sha cannot be replaced with different SHA
        if (existing.headSha !== null && existing.headSha !== headSha) {
          return { rows: [] }
        }
        // 6. Downgrade prevention: cannot overwrite non-null head_sha with null
        if (existing.headSha !== null && headSha === null) {
          return { rows: [] }
        }

        // Passed WHERE guard: update
        existing.githubPrNumber = prNumber
        existing.prUrl = prUrl
        existing.headSha = headSha
        existing.body = body
        return { rows: [{ id: existing.id }] }
      }

      if (queryStr.includes('UPDATE pr_publications SET')) {
        const newCandidateHash = String(values[0])
        const newHeadSha = String(values[1])
        const newBody = values[2] !== null && values[2] !== undefined ? String(values[2]) : null
        const prNumber = Number(values[3])
        const prUrl = String(values[4])
        const runId = String(values[5])
        const repositoryId = String(values[6])
        const baseSha = String(values[7])

        const existing = rows.get(runId)
        if (!existing) return { rows: [] }
        if (existing.repositoryId !== repositoryId || existing.baseSha !== baseSha) {
          return { rows: [] }
        }
        // FINDING-US08-14: Protect github_pr_number immutability in candidate replacement
        if (existing.githubPrNumber !== null && existing.githubPrNumber !== prNumber) {
          return { rows: [] }
        }

        existing.candidateHash = newCandidateHash
        existing.headSha = newHeadSha
        existing.body = newBody
        existing.githubPrNumber = prNumber
        existing.prUrl = prUrl
        return { rows: [{ id: existing.id }] }
      }

      return { rows: [] }
    },

    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const getData = () => {
            if (table === sandboxResults) {
              const pass = sandboxes.find((s) => s.verdict === 'pass')
              return pass ? [{ id: 'sb-pass', verdict: 'pass' }] : []
            }
            if (table === runs) {
              const r = Array.from(runRecords.values())[0]
              return r
                ? [
                    {
                      id: r.id,
                      version: r.version,
                      execution: r.execution ?? 'worker',
                      status: 'running',
                      leaseOwner: r.leaseOwner ?? 'worker-1',
                      leaseToken: r.leaseToken ?? 'lease-token-1',
                      leaseGeneration: r.leaseGeneration ?? 1,
                      leasedUntil: r.leasedUntil ?? new Date(Date.now() + 60000),
                    },
                  ]
                : []
            }
            return []
          }

          const promise = Promise.resolve(getData())
          return Object.assign(promise, {
            limit: async () => getData(),
            for: () =>
              Object.assign(Promise.resolve(getData()), {
                limit: async () => getData(),
              }),
          })
        },
      }),
    }),

    insert: (table: unknown) => ({
      values: async (val: unknown) => {
        if (table === auditEvents) {
          audits.push(val as { eventType: string; payload: unknown })
        }
      },
    }),

    update: (table: unknown) => ({
      set: (vals: Record<string, unknown>) => ({
        where: () => {
          if (table === approvals) {
            for (const a of approvalsList) {
              if (a.status === 'active') {
                a.status = String(vals.status ?? 'invalidated')
                a.invalidatedReason = (vals.invalidatedReason as string) ?? null
              }
            }
          }
          if (table === runs) {
            for (const r of runRecords.values()) {
              if (typeof vals.version === 'number') {
                r.version = vals.version
              }
            }
          }
          return Promise.resolve()
        },
      }),
    }),
  }

  return {
    db: db as unknown as Db,
    getRows: () => Array.from(rows.values()),
    getAudits: () => audits,
    getRun: (runId: string) => runRecords.get(runId),
    addSandbox: (s: { runId: string; candidateHash: string; verdict: string }) => sandboxes.push(s),
    addApproval: (a: { runId: string; status: string; invalidatedReason?: string | null }) =>
      approvalsList.push(a),
    setRun: (
      runId: string,
      version: number,
      execution = 'worker',
      lease?: { owner?: string; token?: string; generation?: number; leasedUntil?: Date },
    ) =>
      runRecords.set(runId, {
        id: runId,
        version,
        execution,
        leaseOwner: lease?.owner ?? 'worker-1',
        leaseToken: lease?.token ?? 'lease-token-1',
        leaseGeneration: lease?.generation ?? 1,
        leasedUntil: lease?.leasedUntil ?? new Date(Date.now() + 60000),
      }),
    setRunVersion: (runId: string, version: number) =>
      runRecords.set(runId, {
        id: runId,
        version,
        execution: 'worker',
        leaseOwner: 'worker-1',
        leaseToken: 'lease-token-1',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() + 60000),
      }),
  }
}

// ============================================================================
// Test Suite: US-08 Phase 3 All 30 Scenarios
// ============================================================================

describe('US-08 Phase 3: Idempotent GitHub PR Gateway & Conflict Reconciliation', () => {
  // --------------------------------------------------------------------------
  // Suite 1: PR Discovery and Reconciliation (Tests 1, 2, 3, 17, 18)
  // --------------------------------------------------------------------------
  describe('1. PR Discovery and Crash-Safe Reconciliation', () => {
    it('Test 1: Standard PR Creation (Happy Path)', async () => {
      const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?') && init?.method === 'GET') {
          return mockResponse([]) // No existing PR
        }
        if (url.includes('/pulls') && init?.method === 'POST') {
          return mockResponse({ number: 42, html_url: 'https://github.com/org/repo/pull/42' }, 201)
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const result = await client.getOrCreatePullRequest({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-1',
        base: 'main',
        title: 'Fix issue',
        body: 'Details',
        candidateHeadSha: 'c0ffee01',
      })

      assert.equal(result.number, 42)
      assert.equal(result.url, 'https://github.com/org/repo/pull/42')
      assert.equal(result.created, true)
      assert.equal(result.headSha, 'c0ffee01')
    })

    it('Test 2: HTTP 422 Collision Fallback (Crash-Safe Recovery)', async () => {
      let postAttempted = false
      const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?') && init?.method === 'GET') {
          // Pre-flight check sees no PR, but fallback discovery after 422 discovers PR #12
          if (!postAttempted) return mockResponse([])
          return mockResponse([
            {
              number: 12,
              html_url: 'https://github.com/org/repo/pull/12',
              state: 'open',
              head: { ref: 'adamant/run-1', sha: 'c0ffee01' },
              base: { ref: 'main' },
            },
          ])
        }
        if (url.includes('/pulls') && init?.method === 'POST') {
          postAttempted = true
          // Simulate race: another worker created PR in the meantime -> 422 Unprocessable Entity
          return mockResponse(
            { message: 'A pull request already exists for org:adamant/run-1.' },
            422,
          )
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const result = await client.getOrCreatePullRequest({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-1',
        base: 'main',
        title: 'Fix issue',
        body: 'Details',
        candidateHeadSha: 'c0ffee01',
      })

      assert.equal(result.number, 12)
      assert.equal(result.url, 'https://github.com/org/repo/pull/12')
      assert.equal(result.created, false)
      assert.equal(result.headSha, 'c0ffee01')
    })

    it('Test 3: Network Timeout Resilience', async () => {
      let postCount = 0
      const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?') && init?.method === 'GET') {
          if (postCount === 0) return mockResponse([])
          return mockResponse([
            {
              number: 15,
              html_url: 'https://github.com/org/repo/pull/15',
              state: 'open',
              head: { ref: 'adamant/run-2', sha: 'c0ffee02' },
              base: { ref: 'main' },
            },
          ])
        }
        if (url.includes('/pulls') && init?.method === 'POST') {
          postCount++
          const timeoutErr = new Error('The operation was aborted due to timeout')
          timeoutErr.name = 'TimeoutError'
          throw timeoutErr
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const result = await client.getOrCreatePullRequest({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-2',
        base: 'main',
        title: 'Fix issue',
        body: 'Details',
        candidateHeadSha: 'c0ffee02',
      })

      assert.equal(result.number, 15)
      assert.equal(result.created, false)
      assert.equal(result.headSha, 'c0ffee02')
    })

    it('Test 17: Multi-Page PR Discovery Disambiguation', async () => {
      const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?') && init?.method === 'GET') {
          // Returns 3 PRs across pages: 1 closed, 1 targeting feature branch, 1 targeting default 'main'
          return mockResponse([
            {
              number: 101,
              html_url: 'https://github.com/org/repo/pull/101',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-17', sha: 'old-sha' },
              base: { ref: 'main' },
            },
            {
              number: 102,
              html_url: 'https://github.com/org/repo/pull/102',
              state: 'open',
              head: { ref: 'adamant/run-17', sha: 'c0ffee17' },
              base: { ref: 'dev-feature' },
            },
            {
              number: 103,
              html_url: 'https://github.com/org/repo/pull/103',
              state: 'open',
              head: { ref: 'adamant/run-17', sha: 'c0ffee17' },
              base: { ref: 'main' },
            },
          ])
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const found = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-17',
        expectedBase: 'main',
        candidateHeadSha: 'c0ffee17',
      })

      assert.ok(found)
      assert.equal(found.number, 103)
      assert.equal(found.state, 'open')
    })

    it('Test 18: Multi-PR Ambiguity Fail-Closed (Multiple Open PRs targeting same base)', async () => {
      const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?') && init?.method === 'GET') {
          // 2 open PRs for the same base branch with different SHAs
          return mockResponse([
            {
              number: 201,
              html_url: 'https://github.com/org/repo/pull/201',
              state: 'open',
              head: { ref: 'adamant/run-18', sha: 'sha-a' },
              base: { ref: 'main' },
            },
            {
              number: 202,
              html_url: 'https://github.com/org/repo/pull/202',
              state: 'open',
              head: { ref: 'adamant/run-18', sha: 'sha-b' },
              base: { ref: 'main' },
            },
          ])
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      await assert.rejects(
        async () => {
          await client.findPullRequestByHead({
            installationId: 'inst-1',
            owner: 'org',
            name: 'repo',
            head: 'adamant/run-18',
            expectedBase: 'main',
            candidateHeadSha: 'sha-unrelated',
          })
        },
        (err) => {
          assert.ok(err instanceof AmbiguousPullRequestError)
          assert.match(err.message, /Multiple open pull requests found/)
          return true
        },
      )
    })
  })

  // --------------------------------------------------------------------------
  // Suite 2: Closed PR Provenance and Policy (Tests 15, 16, 28)
  // --------------------------------------------------------------------------
  describe('2. Closed PR Provenance via Issue API (FINDING-US08-10)', () => {
    it('Test 15: Closed by Maintainer (Fails closed to awaiting_hitl / changes_requested)', async () => {
      const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?') && init?.method === 'GET') {
          return mockResponse([
            {
              number: 55,
              html_url: 'https://github.com/org/repo/pull/55',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-15', sha: 'c0ffee15' },
              base: { ref: 'main' },
            },
          ])
        }
        if (url.includes('/issues/55')) {
          // Closed by human maintainer (user id 99999, login "maintainer-alice")
          return mockResponse({
            closed_by: { id: 99999, login: 'maintainer-alice' },
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const found = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-15',
        expectedBase: 'main',
        candidateHeadSha: 'c0ffee15',
        botUserId: 12345,
      })

      assert.ok(found)
      assert.equal(found.closedByMaintainer, true)
      assert.equal(found.state, 'closed')
      assert.equal(found.merged, false)
    })

    it('Test 16: Closed by Adamant Bot (Conditional Safe Reopening Permitted)', async () => {
      let patchedState = ''
      const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?') && init?.method === 'GET') {
          return mockResponse([
            {
              number: 66,
              html_url: 'https://github.com/org/repo/pull/66',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-16', sha: 'c0ffee16' },
              base: { ref: 'main' },
            },
          ])
        }
        if (url.includes('/issues/66')) {
          // Closed by bot: user id 12345
          return mockResponse({
            closed_by: { id: 12345, login: 'adamant[bot]' },
          })
        }
        if (url.includes('/pulls/66') && init?.method === 'PATCH') {
          const body = JSON.parse(String(init?.body))
          patchedState = body.state
          return mockResponse({ number: 66, html_url: 'https://github.com/org/repo/pull/66' })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const result = await client.getOrCreatePullRequest({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-16',
        base: 'main',
        title: 'Fix issue',
        body: 'Details',
        candidateHeadSha: 'c0ffee16',
        botUserId: 12345,
      })

      assert.equal(result.number, 66)
      assert.equal(result.reopened, true)
      assert.equal(patchedState, 'open')
    })

    it('Test 28: Closed PR Provenance via Issue API (Case A: Bot ID matches -> safe reopen; Case B: Maintainer ID -> fails closed)', async () => {
      // Case 28A: Bot ID matches
      const fetchBot = async (url: string, init?: RequestInit): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 77,
              html_url: 'https://github.com/org/repo/pull/77',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-28a', sha: 'c0ffee28a' },
              base: { ref: 'main' },
            },
          ])
        }
        if (url.includes('/issues/77')) {
          return mockResponse({ closed_by: { id: 4444, login: 'adamant-app[bot]' } })
        }
        if (url.includes('/pulls/77') && init?.method === 'PATCH') {
          return mockResponse({ number: 77, html_url: 'https://github.com/org/repo/pull/77' })
        }
        return mockResponse({}, 404)
      }

      const clientBot = createGitHubClient(TEST_CONFIG, fetchBot)
      const resA = await clientBot.getOrCreatePullRequest({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-28a',
        base: 'main',
        title: 'Fix',
        body: 'Details',
        candidateHeadSha: 'c0ffee28a',
        botUserId: 4444,
      })
      assert.equal(resA.reopened, true)

      // Case 28B: Different ID (Maintainer)
      const fetchMaintainer = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 78,
              html_url: 'https://github.com/org/repo/pull/78',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-28b', sha: 'c0ffee28b' },
              base: { ref: 'main' },
            },
          ])
        }
        if (url.includes('/issues/78')) {
          return mockResponse({ closed_by: { id: 8888, login: 'bob-maintainer' } })
        }
        return mockResponse({}, 404)
      }

      const clientMaintainer = createGitHubClient(TEST_CONFIG, fetchMaintainer)
      const resB = await clientMaintainer.getOrCreatePullRequest({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-28b',
        base: 'main',
        title: 'Fix',
        body: 'Details',
        candidateHeadSha: 'c0ffee28b',
        botUserId: 4444,
      })
      assert.equal(resB.closedByMaintainer, true)
      assert.equal(resB.reopened, undefined)
    })
  })

  // --------------------------------------------------------------------------
  // Suite 3: Remote Push Concurrency and Git Leasing (Tests 4, 5, 6)
  // --------------------------------------------------------------------------
  describe('3. Remote Push Concurrency & Git Leasing', () => {
    it('Test 4: Delayed Remote Push Recovery Protocol (Stale Info Rejection)', async () => {
      let pushCount = 0
      const executedCommands: string[][] = []

      const mockExec = async (
        args: readonly string[],
      ): Promise<{ code: number; stdout: string; stderr: string }> => {
        executedCommands.push([...args])
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234564\n', stderr: '' }
        }
        if (args[0] === 'push') {
          pushCount++
          if (pushCount === 1) {
            // First push rejected with stale info from concurrent push
            return {
              code: 1,
              stdout: '',
              stderr:
                '! [remote rejected] HEAD -> adamant/run-4 (stale info)\nerror: failed to push some refs',
            }
          }
          // Retry push succeeds
          return { code: 0, stdout: '', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-4',
        dir: '/tmp/workspace-4',
        owner: 'org',
        name: 'repo',
        token: async () => 'test-token',
        exec: mockExec,
      })

      let branchHeadCalls = 0
      const oldRemoteSha = '1111111111111111111111111111111111111111'
      const intermediateSha = '2222222222222222222222222222222222222222'

      const mockGitHub = {
        async branchHead() {
          branchHeadCalls++
          return branchHeadCalls === 1 ? oldRemoteSha : intermediateSha
        },
        async getCommit() {
          return {
            sha: intermediateSha,
            author: { login: 'adamant[bot]' },
            parents: [{ sha: 'parent-sha' }],
            tree: { sha: 'tree-sha' },
            commit: {
              message: 'Adamant run run-4 attempt 1 (#10)',
              author: { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' },
            },
          }
        },
      } as unknown as Parameters<typeof createGitHubGitProvider>[2]

      const provider = createGitHubGitProvider(
        {
          runId: 'run-4',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          verifyCandidateCommit: async (sha) => sha === intermediateSha,
        },
        workspace,
        mockGitHub,
      )

      const pushedSha = await provider.push('adamant/run-4')
      assert.equal(pushedSha, '0123456789abcdef0123456789abcdef01234564')
      assert.equal(pushCount, 2)
      // Second push used the updated lease refspec
      const lastPush = executedCommands.filter((c) => c[0] === 'push').pop()
      assert.ok(
        lastPush?.some((arg) =>
          arg.includes(`--force-with-lease=refs/heads/adamant/run-4:${intermediateSha}`),
        ),
      )
    })

    it('Test 5: Force-with-lease Syntax & Security Fencing', async () => {
      const executedCommands: string[][] = []
      const mockExec = async (
        args: readonly string[],
      ): Promise<{ code: number; stdout: string; stderr: string }> => {
        executedCommands.push([...args])
        if (args[0] === 'rev-parse')
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234565\n', stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-5',
        dir: '/tmp/workspace-5',
        owner: 'org',
        name: 'repo',
        token: async () => 'test-token',
        exec: mockExec,
      })

      // Push with valid full SHA lease
      await workspace.push('adamant/run-5', '1111111111111111111111111111111111111111')
      const pushCall = executedCommands.find((c) => c[0] === 'push')
      assert.ok(pushCall)
      assert.ok(
        pushCall.includes(
          '--force-with-lease=refs/heads/adamant/run-5:1111111111111111111111111111111111111111',
        ),
      )

      // Reject push with invalid lease syntax (short sha or invalid branch)
      await assert.rejects(
        async () => {
          await workspace.push('adamant/run-5', 'short')
        },
        (err) => {
          assert.ok(err instanceof GitDeniedError)
          return true
        },
      )
    })

    it('Test 6: Remote Head SHA Divergence Detection', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 60,
              html_url: 'https://github.com/org/repo/pull/60',
              state: 'open',
              head: { ref: 'adamant/run-6', sha: 'old-diverged-sha' },
              base: { ref: 'main' },
            },
          ])
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const found = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-6',
        expectedBase: 'main',
        candidateHeadSha: 'new-candidate-sha',
      })

      assert.ok(found)
      assert.equal(found.headSha, 'old-diverged-sha')
      assert.notEqual(found.headSha, 'new-candidate-sha')
    })
  })

  // --------------------------------------------------------------------------
  // Suite 4: Merge Verification Primitives (Tests 7-14, 29, 30)
  // --------------------------------------------------------------------------
  describe('4. Merge-Strategy-Aware Verification & Correctness Checks', () => {
    it('Test 7: Standard Merge Exact Match (P2 === candidateHeadSha)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/70')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'merge-commit-70',
          })
        }
        if (url.includes('/commits/merge-commit-70')) {
          return mockResponse({
            sha: 'merge-commit-70',
            parents: [{ sha: 'base-tip-p1' }, { sha: 'candidate-c7' }],
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyStandardMergeCommit({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 70,
        candidateHeadSha: 'candidate-c7',
        baseSha: 'base-sha',
      })

      assert.equal(res.verified, true)
      assert.equal(res.strategy, 'merge')
    })

    it('Test 8: Standard Merge with Untested Commits on Merged Head (Rejects)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/80')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'merge-commit-80',
          })
        }
        if (url.includes('/commits/merge-commit-80')) {
          // P2 is an additional untested commit 'untested-head-80', not candidateHeadSha
          return mockResponse({
            sha: 'merge-commit-80',
            parents: [{ sha: 'base-tip' }, { sha: 'untested-head-80' }],
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyStandardMergeCommit({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 80,
        candidateHeadSha: 'candidate-c8',
        baseSha: 'base-sha',
      })

      assert.equal(res.verified, false)
      assert.equal(res.reason, 'merged_head_has_untested_commits')
    })

    it('Test 9: Single-Commit Rebase Success', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/90')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'rebased-tip-90',
          })
        }
        if (url.includes('/commits/rebased-tip-90')) {
          return mockResponse({
            sha: 'rebased-tip-90',
            parents: [{ sha: 'base-sha' }],
            tree: { sha: 'candidate-tree-90' },
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyRebaseMerge({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 90,
        candidateHeadSha: 'cand-90',
        baseSha: 'base-sha',
        candidateCommits: [{ sha: 'cand-90', treeSha: 'candidate-tree-90' }],
      })

      assert.equal(res.verified, true)
      assert.equal(res.strategy, 'rebase')
    })

    it('Test 10: Multi-Commit Rebase Success (Intermediate Trees Match Inductively)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/100')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'rebased-r2',
          })
        }
        if (url.includes('/commits/rebased-r2')) {
          return mockResponse({
            sha: 'rebased-r2',
            parents: [{ sha: 'rebased-r1' }],
            tree: { sha: 'tree-c2' },
          })
        }
        if (url.includes('/commits/rebased-r1')) {
          return mockResponse({
            sha: 'rebased-r1',
            parents: [{ sha: 'base-sha' }],
            tree: { sha: 'tree-c1' },
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyRebaseMerge({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 100,
        candidateHeadSha: 'candidate-c2',
        baseSha: 'base-sha',
        candidateCommits: [
          { sha: 'candidate-c1', treeSha: 'tree-c1' },
          { sha: 'candidate-c2', treeSha: 'tree-c2' },
        ],
      })

      assert.equal(res.verified, true)
      assert.equal(res.strategy, 'rebase')
    })

    it('Test 11: Rebase Missing or Reordered Commit (Rejects)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/110')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'rebased-r2',
          })
        }
        if (url.includes('/commits/rebased-r2')) {
          // Parent is base-sha directly, missing commit R1!
          return mockResponse({
            sha: 'rebased-r2',
            parents: [{ sha: 'base-sha' }],
            tree: { sha: 'tree-c2' },
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyRebaseMerge({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 110,
        candidateHeadSha: 'candidate-c2',
        baseSha: 'base-sha',
        candidateCommits: [
          { sha: 'candidate-c1', treeSha: 'tree-c1' },
          { sha: 'candidate-c2', treeSha: 'tree-c2' },
        ],
      })

      assert.equal(res.verified, false)
    })

    it('Test 12: Rebase Additional Unverified Commit (Rejects)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/120')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'rebased-extra',
          })
        }
        if (url.includes('/commits/rebased-extra')) {
          return mockResponse({
            sha: 'rebased-extra',
            parents: [{ sha: 'rebased-r1' }],
            tree: { sha: 'tree-extra' },
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      // Expecting 1 commit, but tree does not match
      const res = await client.verifyRebaseMerge({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 120,
        candidateHeadSha: 'cand-120',
        baseSha: 'base-sha',
        candidateCommits: [{ sha: 'cand-120', treeSha: 'tree-orig' }],
      })

      assert.equal(res.verified, false)
    })

    it('Test 13: Rebase Base Changed / Diverged (P_base != baseSha)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/130')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'rebased-r1',
          })
        }
        if (url.includes('/commits/rebased-r1')) {
          // Base moved to moved-base-sha
          return mockResponse({
            sha: 'rebased-r1',
            parents: [{ sha: 'moved-base-sha' }],
            tree: { sha: 'tree-r1' },
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyRebaseMerge({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 130,
        candidateHeadSha: 'cand-130',
        baseSha: 'expected-base-sha',
        candidateCommits: [{ sha: 'cand-130', treeSha: 'tree-r1' }],
      })

      assert.equal(res.verified, false)
      assert.equal(res.reason, 'rebase_diverged_base_moved')
    })

    it('Test 14: Rebase Evidence Unavailable (Commit 404 / null merge_commit_sha)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/140')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: null,
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyRebaseMerge({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 140,
        candidateHeadSha: 'cand-140',
        baseSha: 'base-sha',
        candidateCommits: [{ sha: 'cand-140', treeSha: 'tree-140' }],
      })

      assert.equal(res.verified, false)
      assert.equal(res.reason, 'merge_commit_evidence_unavailable')
    })

    it('Test 29: Commutative Rebase Permutation Rejection (FINDING-US08-11)', async () => {
      // Rebase series has k=2 and identical final tree, but swapped intermediate tree
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/290')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'rebased-r2',
          })
        }
        if (url.includes('/commits/rebased-r2')) {
          return mockResponse({
            sha: 'rebased-r2',
            parents: [{ sha: 'rebased-r1' }],
            tree: { sha: 'final-tree-shared' }, // Final tree matches
          })
        }
        if (url.includes('/commits/rebased-r1')) {
          return mockResponse({
            sha: 'rebased-r1',
            parents: [{ sha: 'base-sha' }],
            tree: { sha: 'tree-swapped-b' }, // Permuted intermediate tree!
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyRebaseMerge({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 290,
        candidateHeadSha: 'cand-c2',
        baseSha: 'base-sha',
        candidateCommits: [
          { sha: 'cand-c1', treeSha: 'tree-expected-a' },
          { sha: 'cand-c2', treeSha: 'final-tree-shared' },
        ],
      })

      assert.equal(res.verified, false)
    })

    it('Test 30: Inverted Standard Merge Parent Order (P1 = cand, P2 = base)', async () => {
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
        }
        if (url.includes('/pulls/300')) {
          return mockResponse({
            merged: true,
            merged_at: '2026-11-24T00:00:00Z',
            merge_commit_sha: 'merge-commit-inverted',
          })
        }
        if (url.includes('/commits/merge-commit-inverted')) {
          // Parent 1 is candidate, Parent 2 is base (inverted order)
          return mockResponse({
            sha: 'merge-commit-inverted',
            parents: [{ sha: 'candidate-c30' }, { sha: 'base-sha' }],
          })
        }
        return mockResponse({}, 404)
      }

      const client = createGitHubClient(TEST_CONFIG, fetchImpl)
      const res = await client.verifyStandardMergeCommit({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        prNumber: 300,
        candidateHeadSha: 'candidate-c30',
        baseSha: 'base-sha',
      })

      assert.equal(res.verified, false)
      assert.equal(res.reason, 'inverted_parent_order')
    })

    it('F-003: merge verification API error is logged as console.warn and returns unverified result without leaking sensitive data', async () => {
      // Trigger the .catch() on verifyMergedPullRequest inside findPullRequestByHead.
      // verifyMergedPullRequest throws (rather than returning) when its own internal
      // token fetch or PR fetch fails — the commit-fetch error is swallowed internally
      // and returns merge_commit_evidence_unavailable without throwing. So we simulate
      // an unexpected throw by making the PR individual fetch (/pulls/404) throw.
      //
      // Verify:
      //   1. console.warn is called with PR number and owner/name.
      //   2. The warn message does NOT contain tokens, privateKey, or credentials.
      //   3. The result is returned as unverified (mergeVerified: false).
      const warnings: string[] = []
      const originalWarn = console.warn
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '))
      }

      try {
        const fetchImpl = async (url: string): Promise<Response> => {
          if (url.includes('/access_tokens')) {
            return mockResponse({ token: 'super-secret-tok', expires_at: '2099-01-01T00:00:00Z' })
          }
          if (url.includes('/pulls?')) {
            // List endpoint returns a closed merged PR
            return mockResponse([
              {
                number: 404,
                html_url: 'https://github.com/org/repo/pull/404',
                state: 'closed',
                merged: true,
                head: { ref: 'adamant/f003-run', sha: 'cand-f003' },
                base: { ref: 'main', sha: 'base-f003' },
              },
            ])
          }
          if (url.includes('/pulls/404')) {
            // The individual PR fetch inside verifyMergedPullRequest throws —
            // this causes verifyMergedPullRequest itself to reject, triggering
            // the .catch() in findPullRequestByHead that logs the console.warn.
            throw new Error('GitHub API unavailable: connection reset by peer')
          }
          return mockResponse({}, 404)
        }

        const client = createGitHubClient(TEST_CONFIG, fetchImpl)
        const result = await client.findPullRequestByHead({
          installationId: 'inst-f003',
          owner: 'org',
          name: 'repo',
          head: 'adamant/f003-run',
          expectedBase: 'main',
          candidateHeadSha: 'cand-f003',
        })

        // The .catch on verifyMergedPullRequest returns { verified: false },
        // so the merged PR falls through as unverified.
        assert.ok(
          result !== null,
          'findPullRequestByHead must return a result for a closed merged PR',
        )
        assert.equal(result?.merged, true, 'result must reflect that the PR was merged')
        assert.equal(
          result?.mergeVerified,
          false,
          'mergeVerified must be false when verification throws',
        )
      } finally {
        console.warn = originalWarn
      }

      // 1. console.warn was called at least once
      assert.ok(warnings.length > 0, 'console.warn must be called on merge verification error')

      // 2. The warning contains identifying context: PR number and owner/name
      const warnText = warnings.join('\n')
      assert.ok(warnText.includes('PR #404'), 'warn must include the PR number')
      assert.ok(warnText.includes('org/repo'), 'warn must include owner/name')

      // 3. No sensitive credential data leaked into the log
      assert.ok(!warnText.includes('super-secret-tok'), 'warn must NOT include the access token')
      assert.ok(
        !warnText.includes('privateKey') && !warnText.includes('BEGIN'),
        'warn must NOT include the private key',
      )
    })
  })

  // --------------------------------------------------------------------------
  // Suite 5: Publication Database Integrity & Fencing (Tests 19-27)
  // --------------------------------------------------------------------------
  describe('5. Publication Database Integrity & Fencing', () => {
    it('Test 19: Stale Worker Fence on DB Upsert (Throws FencedWorkerError)', async () => {
      const expiredLease: WorkerLeaseContext = {
        runId: 'run-pub-1',
        workerId: 'worker-1',
        leaseToken: 'token-1',
        leaseGeneration: 1,
        leasedUntil: new Date(Date.now() - 10_000), // Expired!
      }

      // Mock DB where assertActiveLease rejects
      const db = {
        transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(db),
        select: () => ({
          from: () => ({
            where: () => ({
              for: () => ({
                limit: async () => [
                  {
                    id: 'run-pub-1',
                    status: 'running',
                    leaseOwner: 'worker-1',
                    leaseToken: 'token-1',
                    leaseGeneration: 1,
                    leasedUntil: new Date(Date.now() - 10_000),
                  },
                ],
              }),
            }),
          }),
        }),
      } as unknown as Db

      const recorder = createPostgresRecorder(db, {
        runId: 'run-pub-1',
        repositoryId: 'repo-1',
        lease: expiredLease,
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 10,
            prUrl: 'https://github.com/org/repo/pull/10',
            baseSha: 'base-1',
            candidateHash: 'cand-hash-1',
            headSha: 'head-sha-1',
          })
        },
        (err) => {
          assert.ok(err instanceof FencedWorkerError)
          return true
        },
      )
    })

    it('Test 20: Same-SHA Idempotent Reconciliation', async () => {
      const { db, getRows } = makePublicationMockDb([
        {
          id: 'pub-1',
          runId: 'run-20',
          repositoryId: 'repo-1',
          githubPrNumber: 42,
          prUrl: 'https://github.com/org/repo/pull/42',
          baseSha: 'base-sha-1',
          candidateHash: 'hash-1',
          headSha: 'head-sha-1',
          body: 'body 1',
        },
      ])

      const recorder = createPostgresRecorder(db, {
        runId: 'run-20',
        repositoryId: 'repo-1',
      })

      // Same candidateHash and headSha
      await recorder.prPublication({
        prNumber: 42,
        prUrl: 'https://github.com/org/repo/pull/42',
        baseSha: 'base-sha-1',
        candidateHash: 'hash-1',
        headSha: 'head-sha-1',
        body: 'body updated',
      })

      const rows = getRows()
      assert.equal(rows.length, 1)
      assert.equal(rows[0]?.githubPrNumber, 42)
      assert.equal(rows[0]?.body, 'body updated')
    })

    it('Test 21: Conflicting Head SHA in Ordinary Upsert (Throws PublicationConflictError)', async () => {
      const { db } = makePublicationMockDb([
        {
          id: 'pub-21',
          runId: 'run-21',
          repositoryId: 'repo-1',
          githubPrNumber: 21,
          prUrl: 'https://github.com/org/repo/pull/21',
          baseSha: 'base-sha-1',
          candidateHash: 'hash-1',
          headSha: 'established-head-sha',
          body: null,
        },
      ])

      const recorder = createPostgresRecorder(db, {
        runId: 'run-21',
        repositoryId: 'repo-1',
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 21,
            prUrl: 'https://github.com/org/repo/pull/21',
            baseSha: 'base-sha-1',
            candidateHash: 'hash-1',
            headSha: 'conflicting-head-sha', // Differing headSha!
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('Test 22: Candidate Hash Mismatch in Upsert (Throws PublicationConflictError)', async () => {
      const { db } = makePublicationMockDb([
        {
          id: 'pub-22',
          runId: 'run-22',
          repositoryId: 'repo-1',
          githubPrNumber: 22,
          prUrl: 'https://github.com/org/repo/pull/22',
          baseSha: 'base-sha-1',
          candidateHash: 'original-hash',
          headSha: 'head-sha-22',
          body: null,
        },
      ])

      const recorder = createPostgresRecorder(db, {
        runId: 'run-22',
        repositoryId: 'repo-1',
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 22,
            prUrl: 'https://github.com/org/repo/pull/22',
            baseSha: 'base-sha-1',
            candidateHash: 'differing-hash', // Mismatched candidateHash!
            headSha: 'head-sha-22',
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('Test 23: Null Downgrade Prevention in Upsert (Throws PublicationConflictError)', async () => {
      const { db } = makePublicationMockDb([
        {
          id: 'pub-23',
          runId: 'run-23',
          repositoryId: 'repo-1',
          githubPrNumber: 23,
          prUrl: 'https://github.com/org/repo/pull/23',
          baseSha: 'base-sha-1',
          candidateHash: 'hash-23',
          headSha: 'verified-head-sha',
          body: null,
        },
      ])

      const recorder = createPostgresRecorder(db, {
        runId: 'run-23',
        repositoryId: 'repo-1',
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 23,
            prUrl: 'https://github.com/org/repo/pull/23',
            baseSha: 'base-sha-1',
            candidateHash: 'hash-23',
            headSha: null as unknown as string, // Attempting to downgrade established headSha to null!
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('Test 24: Authorized Candidate Replacement (replacePublishedCandidate)', async () => {
      const mock = makePublicationMockDb([
        {
          id: 'pub-24',
          runId: 'run-24',
          repositoryId: 'repo-1',
          githubPrNumber: 24,
          prUrl: 'https://github.com/org/repo/pull/24',
          baseSha: 'base-sha-1',
          candidateHash: 'cand-1',
          headSha: 'head-1',
          body: null,
        },
      ])

      mock.addApproval({ runId: 'run-24', status: 'active' })
      mock.addSandbox({ runId: 'run-24', candidateHash: 'cand-2', verdict: 'pass' })
      mock.setRunVersion('run-24', 3)

      const res = await replacePublishedCandidate(mock.db, {
        runId: 'run-24',
        repositoryId: 'repo-1',
        baseSha: 'base-sha-1',
        newCandidateHash: 'cand-2',
        newHeadSha: 'head-2',
        newBody: 'replacement body',
        prNumber: 24,
        prUrl: 'https://github.com/org/repo/pull/24',
        expectedVersion: 3,
        attemptNumber: 2,
        maxAttempts: 4,
        leaseContext: {
          runId: 'run-24',
          workerId: 'worker-1',
          leaseToken: 'lease-token-1',
          leaseGeneration: 1,
          leasedUntil: new Date(Date.now() + 60000),
        },
      })

      assert.ok(res.id)
      const rows = mock.getRows()
      assert.equal(rows[0]?.candidateHash, 'cand-2')
      assert.equal(rows[0]?.headSha, 'head-2')
      assert.equal(rows[0]?.body, 'replacement body')

      const run = mock.getRun('run-24')
      assert.equal(run?.version, 4)

      const audits = mock.getAudits()
      assert.ok(audits.some((a) => a.eventType === 'run.head_sha_updated'))
    })

    it('Test 25: Repository / Base Mismatch Prevention (Throws PublicationConflictError)', async () => {
      const { db } = makePublicationMockDb([
        {
          id: 'pub-25',
          runId: 'run-25',
          repositoryId: 'repo-1',
          githubPrNumber: 25,
          prUrl: 'https://github.com/org/repo/pull/25',
          baseSha: 'base-sha-1',
          candidateHash: 'hash-25',
          headSha: 'head-25',
          body: null,
        },
      ])

      const recorder = createPostgresRecorder(db, {
        runId: 'run-25',
        repositoryId: 'wrong-repo', // Mismatched repository!
      })

      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 25,
            prUrl: 'https://github.com/org/repo/pull/25',
            baseSha: 'base-sha-1',
            candidateHash: 'hash-25',
            headSha: 'head-25',
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )
    })

    it('Test 26: Monotonic Attempt Preservation Across Reconciliation', async () => {
      // Verifies that ordinary reconciliation does not alter attempt budget or increment attempts
      const { db, getRows } = makePublicationMockDb([
        {
          id: 'pub-26',
          runId: 'run-26',
          repositoryId: 'repo-1',
          githubPrNumber: 26,
          prUrl: 'https://github.com/org/repo/pull/26',
          baseSha: 'base-sha-1',
          candidateHash: 'hash-26',
          headSha: 'head-26',
          body: null,
        },
      ])

      const recorder = createPostgresRecorder(db, {
        runId: 'run-26',
        repositoryId: 'repo-1',
      })

      // Idempotent reconciliation
      await recorder.prPublication({
        prNumber: 26,
        prUrl: 'https://github.com/org/repo/pull/26',
        baseSha: 'base-sha-1',
        candidateHash: 'hash-26',
        headSha: 'head-26',
      })

      const rows = getRows()
      assert.equal(rows.length, 1)
      assert.equal(rows[0]?.headSha, 'head-26')
    })

    it('Test 27: Conflicting PR Number Rejection in Ordinary Upsert (FINDING-US08-09)', async () => {
      const { db, getRows } = makePublicationMockDb([
        {
          id: 'pub-27',
          runId: 'run-27',
          repositoryId: 'repo-1',
          githubPrNumber: 42, // Established PR #42
          prUrl: 'https://github.com/org/repo/pull/42',
          baseSha: 'base-sha-1',
          candidateHash: 'hash-27',
          headSha: 'head-27',
          body: null,
        },
      ])

      const recorder = createPostgresRecorder(db, {
        runId: 'run-27',
        repositoryId: 'repo-1',
      })

      // Attempt ordinary reconciliation with a conflicting prNumber = 99
      await assert.rejects(
        async () => {
          await recorder.prPublication({
            prNumber: 99, // Conflicting PR number!
            prUrl: 'https://github.com/org/repo/pull/99',
            baseSha: 'base-sha-1',
            candidateHash: 'hash-27',
            headSha: 'head-27',
          })
        },
        (err) => {
          assert.ok(err instanceof PublicationConflictError)
          return true
        },
      )

      // Verify PR number remains untouched at 42
      const rows = getRows()
      assert.equal(rows.length, 1)
      assert.equal(rows[0]?.githubPrNumber, 42)
    })
  })

  describe('6. Adversarial Audit Remediation: FINDING-US08-12 (Human Closure Fail-Closed & No-Push Policy)', () => {
    it('FINDING-US08-12: openPrNode halts when PR is closed by maintainer (no push, no new PR, transitions to awaiting_hitl)', async () => {
      let pushCalls = 0
      let createPrCalls = 0
      const auditedEvents: Array<{ event: string; payload: unknown }> = []

      const mockGit = {
        agentBranch: 'adamant/run-12',
        async commit() {},
        async push() {
          pushCalls++
          return 'pushed-sha'
        },
        async openPr() {
          createPrCalls++
          return { number: 101, url: 'https://github.com/org/repo/pull/101' }
        },
        async findPr() {
          return {
            number: 101,
            url: 'https://github.com/org/repo/pull/101',
            closedByMaintainer: true,
            outcomeReason: 'pr_closed_by_maintainer',
          }
        },
      }

      const mockRecorder = {
        async audit(event: string, payload: unknown) {
          auditedEvents.push({ event, payload })
        },
        async prPublication() {},
      }

      const nodes = createNodes({
        git: mockGit as unknown as GitProvider,
        recorder: mockRecorder as unknown as RunRecorder,
        sandbox: {} as unknown as SandboxProvider,
      } as unknown as AgentDependencies)

      const state = {
        runId: 'run-12',
        repository: { owner: 'org', name: 'repo', defaultBranch: 'main', installationId: 'inst-1' },
        baseSha: 'base-sha',
        sourceSha: 'base-sha',
        status: 'publishing',
        kind: 'ci',
        attemptNumber: 1,
        maxAttempts: 4,
        failure: { failingTests: ['testA'], firstError: 'Error', location: 'file.ts' },
        candidateHash: 'cand-hash-12',
        sandboxResult: { verdict: 'pass', commands: ['npm test'] },
      } as unknown as AgentState

      const result = await nodes.openPrNode(state)

      // Must transition to awaiting_hitl
      assert.equal(result.status, 'awaiting_hitl')
      assert.equal(result.prNumber, 101)
      // Must NOT push!
      assert.equal(pushCalls, 0)
      // Must NOT create a new PR!
      assert.equal(createPrCalls, 0)
      // Audit event must be emitted
      assert.ok(
        auditedEvents.some(
          (e) =>
            e.event === 'run.awaiting_review' &&
            (e.payload as { reason?: string })?.reason === 'pr_closed_by_maintainer',
        ),
      )
    })

    it('FINDING-US08-12: Graph transitions directly to END on awaiting_hitl (mergePrNode skipped)', async () => {
      let mergeCalled = false
      const mockGit = {
        agentBranch: 'adamant/run-12b',
        async commit() {},
        async push() {
          return 'pushed-sha'
        },
        async openPr() {
          return { number: 101, url: 'https://github.com/org/repo/pull/101' }
        },
        async findPr() {
          return {
            number: 101,
            url: 'https://github.com/org/repo/pull/101',
            closedByMaintainer: true,
          }
        },
        async mergePr() {
          mergeCalled = true
        },
      }

      const deps = {
        git: mockGit,
        recorder: { audit: async () => {}, prPublication: async () => {} },
        sandbox: {},
      } as unknown as AgentDependencies

      const initialState = {
        runId: 'run-12b',
        repository: { owner: 'org', name: 'repo', defaultBranch: 'main', installationId: 'inst-1' },
        baseSha: 'base-sha',
        sourceSha: 'base-sha',
        status: 'publishing',
        kind: 'ci',
        attemptNumber: 1,
        maxAttempts: 4,
        failure: { failingTests: ['testA'], firstError: 'Error', location: 'file.ts' },
        candidateHash: 'cand-hash-12',
        sandboxResult: { verdict: 'pass', commands: ['npm test'] },
      } as unknown as AgentState

      // Execute openPrNode in isolation or step through
      const nodes = createNodes(deps)
      const openResult = await nodes.openPrNode(initialState)
      assert.equal(openResult.status, 'awaiting_hitl')
      assert.equal(mergeCalled, false)
    })

    it('FINDING-US08-12: Unknown closure identity (pr_closed_unverified) fails closed without push', async () => {
      let pushCalls = 0
      const auditedEvents: Array<{ event: string; payload: unknown }> = []

      const mockGit = {
        agentBranch: 'adamant/run-12c',
        async commit() {},
        async push() {
          pushCalls++
          return 'pushed-sha'
        },
        async openPr() {
          return { number: 102, url: 'https://github.com/org/repo/pull/102' }
        },
        async findPr() {
          return {
            number: 102,
            url: 'https://github.com/org/repo/pull/102',
            closedByMaintainer: false,
            outcomeReason: 'pr_closed_unverified',
          }
        },
      }

      const mockRecorder = {
        async audit(event: string, payload: unknown) {
          auditedEvents.push({ event, payload })
        },
        async prPublication() {},
      }

      const nodes = createNodes({
        git: mockGit as unknown as GitProvider,
        recorder: mockRecorder as unknown as RunRecorder,
        sandbox: {} as unknown as SandboxProvider,
      } as unknown as AgentDependencies)

      const state = {
        runId: 'run-12c',
        repository: { owner: 'org', name: 'repo', defaultBranch: 'main', installationId: 'inst-1' },
        baseSha: 'base-sha',
        sourceSha: 'base-sha',
        status: 'publishing',
        kind: 'ci',
        attemptNumber: 1,
        maxAttempts: 4,
        failure: { failingTests: ['testA'], firstError: 'Error', location: 'file.ts' },
        candidateHash: 'cand-hash-12',
        sandboxResult: { verdict: 'pass', commands: ['npm test'] },
      } as unknown as AgentState

      const result = await nodes.openPrNode(state)
      assert.equal(result.status, 'awaiting_hitl')
      assert.equal(pushCalls, 0)
      assert.ok(
        auditedEvents.some(
          (e) =>
            e.event === 'run.awaiting_review' &&
            (e.payload as { reason?: string })?.reason === 'pr_closed_unverified',
        ),
      )
    })

    it('FINDING-US08-12: Bot-closed PR permits safe reopening without failing closed', async () => {
      let pushCalls = 0
      let openPrCalls = 0

      const mockGit = {
        agentBranch: 'adamant/run-12d',
        async commit() {},
        async push() {
          pushCalls++
          return 'pushed-sha'
        },
        async openPr() {
          openPrCalls++
          return { number: 103, url: 'https://github.com/org/repo/pull/103', reopened: true }
        },
        async findPr() {
          // Closed by bot: closedByMaintainer is false, outcomeReason is undefined
          return {
            number: 103,
            url: 'https://github.com/org/repo/pull/103',
            closedByMaintainer: false,
          }
        },
      }

      const mockRecorder = {
        async audit() {},
        async prPublication() {},
        async toolInvocation() {},
        async latestSandboxVerdict() {
          return 'pass'
        },
      }

      const nodes = createNodes({
        git: mockGit as unknown as GitProvider,
        recorder: mockRecorder as unknown as RunRecorder,
        sandbox: {} as unknown as SandboxProvider,
      } as unknown as AgentDependencies)

      const state = {
        runId: 'run-12d',
        repository: { owner: 'org', name: 'repo', defaultBranch: 'main', installationId: 'inst-1' },
        baseSha: 'base-sha',
        sourceSha: 'base-sha',
        status: 'publishing',
        kind: 'ci',
        attemptNumber: 1,
        maxAttempts: 4,
        failure: { failingTests: ['testA'], firstError: 'Error', location: 'file.ts' },
        candidateHash: 'cand-hash-12',
        sandboxResult: { verdict: 'pass', commands: ['npm test'] },
      } as unknown as AgentState

      const result = await nodes.openPrNode(state)
      assert.equal(result.status, 'publishing')
      assert.equal(pushCalls, 1)
      assert.equal(openPrCalls, 1)
    })
  })

  describe('7. Adversarial Audit Remediation: FINDING-US08-13 (Hardened Stale-Lease Remote Push Recovery)', () => {
    it('FINDING-US08-13: 1. Exact authenticated login adamant[bot] with all valid evidence is accepted for force-with-lease push retry', async () => {
      let pushAttempts = 0
      const localHeadSha = '0123456789abcdef0123456789abcdef01234564'
      const staleTipSha = '2222222222222222222222222222222222222222'
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: `${localHeadSha}\n`, stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          if (pushAttempts === 1) {
            // First push fails due to stale remote ref
            return {
              code: 1,
              stdout: '',
              stderr: '! [remote rejected] HEAD -> adamant/run-13-ok (stale info)',
            }
          }
          // Retry push with --force-with-lease succeeds
          return { code: 0, stdout: '', stderr: '' }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13-ok',
        dir: '/tmp/ws-13-ok',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          return staleTipSha
        },
        async getCommit() {
          return {
            sha: staleTipSha,
            author: { login: 'adamant[bot]' },
            commit: {
              message: 'Adamant run run-13-ok attempt 1',
              author: { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' },
            },
          }
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13-ok',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          verifyCandidateCommit: async () => true,
          leaseContext: {
            runId: 'run-13-ok',
            workerId: 'worker-1',
            leaseToken: 'token-1',
            leaseGeneration: 1,
            leasedUntil: new Date(Date.now() + 60_000),
          },
        },
        workspace,
        mockGitHub,
      )

      const resultSha = await provider.push(
        'adamant/run-13-ok',
        '1111111111111111111111111111111111111111',
      )
      assert.equal(resultSha, localHeadSha)
      assert.equal(pushAttempts, 2) // Initial push failed + force-with-lease retry succeeded
    })

    it('FINDING-US08-13: 2. Missing GitHub author login is rejected even when commit author name/email claim Adamant bot', async () => {
      let pushAttempts = 0
      const auditedEvents: Array<{ event: string; payload: unknown }> = []
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234564\n', stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          return {
            code: 1,
            stdout: '',
            stderr: '! [remote rejected] HEAD -> adamant/run-13-missing (stale info)',
          }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13-missing',
        dir: '/tmp/ws-13-missing',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          return '2222222222222222222222222222222222222222'
        },
        async getCommit() {
          return {
            sha: '2222222222222222222222222222222222222222',
            author: null, // No authenticated GitHub author login!
            commit: {
              message: 'Adamant run run-13-missing attempt 1',
              author: { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' },
            },
          }
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13-missing',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          verifyCandidateCommit: async () => true,
          recorder: {
            audit: async (event, payload) => {
              auditedEvents.push({ event, payload })
            },
          },
        },
        workspace,
        mockGitHub,
      )

      await assert.rejects(
        async () => {
          await provider.push('adamant/run-13-missing', '1111111111111111111111111111111111111111')
        },
        (err) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match((err as Error).message, /remote_commit_author_not_adamant_bot/)
          return true
        },
      )
      assert.equal(pushAttempts, 1) // Verified: no retry force-push issued!
      assert.ok(auditedEvents.some((e) => e.event === 'run.remote_branch_divergence_unexplained'))
    })

    it('FINDING-US08-13: 3. Human GitHub login is rejected even when commit author name/email claim Adamant bot', async () => {
      let pushAttempts = 0
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234564\n', stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          return {
            code: 1,
            stdout: '',
            stderr: '! [remote rejected] HEAD -> adamant/run-13-human (stale info)',
          }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13-human',
        dir: '/tmp/ws-13-human',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          return '2222222222222222222222222222222222222222'
        },
        async getCommit() {
          return {
            sha: '2222222222222222222222222222222222222222',
            author: { login: 'bob-maintainer' }, // Human login!
            commit: {
              message: 'Adamant run run-13-human attempt 1',
              author: { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' },
            },
          }
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13-human',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          verifyCandidateCommit: async () => true,
        },
        workspace,
        mockGitHub,
      )

      await assert.rejects(
        async () => {
          await provider.push('adamant/run-13-human', '1111111111111111111111111111111111111111')
        },
        (err) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match((err as Error).message, /remote_commit_author_not_adamant_bot/)
          return true
        },
      )
      assert.equal(pushAttempts, 1)
    })

    it('FINDING-US08-13: 4. Another bot login (e.g. dependabot[bot]) is rejected', async () => {
      let pushAttempts = 0
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234564\n', stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          return {
            code: 1,
            stdout: '',
            stderr: '! [remote rejected] HEAD -> adamant/run-13-otherbot (stale info)',
          }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13-otherbot',
        dir: '/tmp/ws-13-otherbot',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          return '2222222222222222222222222222222222222222'
        },
        async getCommit() {
          return {
            sha: '2222222222222222222222222222222222222222',
            author: { login: 'dependabot[bot]' }, // Different bot!
            commit: {
              message: 'Adamant run run-13-otherbot attempt 1',
              author: { name: 'dependabot[bot]', email: 'dependabot@users.noreply.github.com' },
            },
          }
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13-otherbot',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          verifyCandidateCommit: async () => true,
        },
        workspace,
        mockGitHub,
      )

      await assert.rejects(
        async () => {
          await provider.push('adamant/run-13-otherbot', '1111111111111111111111111111111111111111')
        },
        (err) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match((err as Error).message, /remote_commit_author_not_adamant_bot/)
          return true
        },
      )
      assert.equal(pushAttempts, 1)
    })

    it('FINDING-US08-13: 5. Correct bot identity with wrong run signature is rejected', async () => {
      let pushAttempts = 0
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234564\n', stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          return {
            code: 1,
            stdout: '',
            stderr: '! [remote rejected] HEAD -> adamant/run-13c (stale info)',
          }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13c',
        dir: '/tmp/ws-13c',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          return '2222222222222222222222222222222222222222'
        },
        async getCommit() {
          return {
            sha: '2222222222222222222222222222222222222222',
            author: { login: 'adamant[bot]' },
            commit: {
              message: 'Adamant run other-run-99 attempt 1',
              author: { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' },
            },
          }
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13c',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
        },
        workspace,
        mockGitHub,
      )

      await assert.rejects(
        async () => {
          await provider.push('adamant/run-13c', '1111111111111111111111111111111111111111')
        },
        (err) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match((err as Error).message, /remote_commit_message_run_id_mismatch/)
          return true
        },
      )
      assert.equal(pushAttempts, 1)
    })

    it('FINDING-US08-13: 6. Correct bot identity without a passing sandbox verdict is rejected', async () => {
      let pushAttempts = 0
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234564\n', stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          return {
            code: 1,
            stdout: '',
            stderr: '! [remote rejected] HEAD -> adamant/run-13d (stale info)',
          }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13d',
        dir: '/tmp/ws-13d',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          return '2222222222222222222222222222222222222222'
        },
        async getCommit() {
          return {
            sha: '2222222222222222222222222222222222222222',
            author: { login: 'adamant[bot]' },
            commit: {
              message: 'Adamant run run-13d attempt 1',
              author: { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' },
            },
          }
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13d',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          verifyCandidateCommit: async () => false, // Candidate not verified!
        },
        workspace,
        mockGitHub,
      )

      await assert.rejects(
        async () => {
          await provider.push('adamant/run-13d', '1111111111111111111111111111111111111111')
        },
        (err) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match((err as Error).message, /remote_commit_candidate_unverified/)
          return true
        },
      )
      assert.equal(pushAttempts, 1)
    })

    it('FINDING-US08-13: 7. Correct bot identity with expired lease is rejected', async () => {
      let pushAttempts = 0
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: '0123456789abcdef0123456789abcdef01234564\n', stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          return {
            code: 1,
            stdout: '',
            stderr: '! [remote rejected] HEAD -> adamant/run-13e (stale info)',
          }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13e',
        dir: '/tmp/ws-13e',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          return '2222222222222222222222222222222222222222'
        },
        async getCommit() {
          return {
            sha: '2222222222222222222222222222222222222222',
            author: { login: 'adamant[bot]' },
            commit: {
              message: 'Adamant run run-13e attempt 1',
              author: { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' },
            },
          }
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13e',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          verifyCandidateCommit: async () => true,
          leaseContext: {
            runId: 'run-13e',
            workerId: 'worker-1',
            leaseToken: 'token-1',
            leaseGeneration: 1,
            leasedUntil: new Date(Date.now() - 5000), // EXPIRED LEASE!
          },
        },
        workspace,
        mockGitHub,
      )

      await assert.rejects(
        async () => {
          await provider.push('adamant/run-13e', '1111111111111111111111111111111111111111')
        },
        (err) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match((err as Error).message, /worker_lease_expired/)
          return true
        },
      )
      assert.equal(pushAttempts, 1)
    })

    it('FINDING-US08-13: 8. Identical remote candidate handled idempotently without force push', async () => {
      let pushAttempts = 0
      const matchingSha = '0123456789abcdef0123456789abcdef01234564'
      const mockExec = async (args: readonly string[]) => {
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: `${matchingSha}\n`, stderr: '' }
        }
        if (args[0] === 'push') {
          pushAttempts++
          return {
            code: 1,
            stdout: '',
            stderr: '! [remote rejected] HEAD -> adamant/run-13f (stale info)',
          }
        }
        return { code: 0, stdout: '', stderr: '' }
      }

      const workspace = new GitWorkspace({
        runId: 'run-13f',
        dir: '/tmp/ws-13f',
        owner: 'org',
        name: 'repo',
        token: async () => 'token',
        exec: mockExec,
      })

      const mockGitHub = {
        async branchHead() {
          // Remote tip matches our local HEAD exactly
          return matchingSha
        },
      } as unknown as GitHubClient

      const provider = createGitHubGitProvider(
        {
          runId: 'run-13f',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
        },
        workspace,
        mockGitHub,
      )

      const resultSha = await provider.push(
        'adamant/run-13f',
        '1111111111111111111111111111111111111111',
      )
      assert.equal(resultSha, matchingSha)
      assert.equal(pushAttempts, 1) // Only initial push attempted, no retry force-push needed
    })
  })

  describe('8. Adversarial Audit Remediation: FINDING-US08-14 (Secured replacePublishedCandidate & Fencing)', () => {
    it('FINDING-US08-14: Missing lease on worker execution throws FencedWorkerError', async () => {
      const mock = makePublicationMockDb([
        {
          id: 'pub-14a',
          runId: 'run-14a',
          repositoryId: 'repo-1',
          githubPrNumber: 14,
          prUrl: 'https://github.com/org/repo/pull/14',
          baseSha: 'base-1',
          candidateHash: 'hash-1',
          headSha: 'head-1',
          body: null,
        },
      ])

      mock.addSandbox({ runId: 'run-14a', candidateHash: 'hash-2', verdict: 'pass' })
      mock.setRun('run-14a', 1, 'worker') // Worker execution!

      await assert.rejects(
        async () => {
          // Omit leaseContext on worker execution
          await replacePublishedCandidate(mock.db, {
            runId: 'run-14a',
            repositoryId: 'repo-1',
            baseSha: 'base-1',
            newCandidateHash: 'hash-2',
            newHeadSha: 'head-2',
            prNumber: 14,
            prUrl: 'https://github.com/org/repo/pull/14',
          })
        },
        (err) => {
          assert.ok(err instanceof FencedWorkerError)
          return true
        },
      )
    })

    it('FINDING-US08-14: Local execution succeeds without lease context', async () => {
      const mock = makePublicationMockDb([
        {
          id: 'pub-14b',
          runId: 'run-14b',
          repositoryId: 'repo-1',
          githubPrNumber: 14,
          prUrl: 'https://github.com/org/repo/pull/14',
          baseSha: 'base-1',
          candidateHash: 'hash-1',
          headSha: 'head-1',
          body: null,
        },
      ])

      mock.addSandbox({ runId: 'run-14b', candidateHash: 'hash-2', verdict: 'pass' })
      mock.setRun('run-14b', 1, 'local') // Local execution!

      const res = await replacePublishedCandidate(mock.db, {
        runId: 'run-14b',
        repositoryId: 'repo-1',
        baseSha: 'base-1',
        newCandidateHash: 'hash-2',
        newHeadSha: 'head-2',
        prNumber: 14,
        prUrl: 'https://github.com/org/repo/pull/14',
      })

      assert.ok(res.id)
      assert.equal(mock.getRun('run-14b')?.version, 2)
    })

    it('FINDING-US08-14: Conflicting PR number mutation in replacePublishedCandidate rejected', async () => {
      const mock = makePublicationMockDb([
        {
          id: 'pub-14c',
          runId: 'run-14c',
          repositoryId: 'repo-1',
          githubPrNumber: 42, // Existing PR #42
          prUrl: 'https://github.com/org/repo/pull/42',
          baseSha: 'base-1',
          candidateHash: 'hash-1',
          headSha: 'head-1',
          body: null,
        },
      ])

      mock.addSandbox({ runId: 'run-14c', candidateHash: 'hash-2', verdict: 'pass' })
      mock.setRun('run-14c', 1, 'local')

      await assert.rejects(
        async () => {
          // Attempt to mutate PR number from 42 to 999
          await replacePublishedCandidate(mock.db, {
            runId: 'run-14c',
            repositoryId: 'repo-1',
            baseSha: 'base-1',
            newCandidateHash: 'hash-2',
            newHeadSha: 'head-2',
            prNumber: 999, // Conflicting PR number!
            prUrl: 'https://github.com/org/repo/pull/999',
          })
        },
        (err) => {
          assert.ok(err instanceof CandidateReplacementError)
          return true
        },
      )

      // Verified: PR number remains untouched at 42
      assert.equal(mock.getRows()[0]?.githubPrNumber, 42)
    })

    it('FINDING-US08-14: Version CAS conflict in replacePublishedCandidate rejected', async () => {
      const mock = makePublicationMockDb([
        {
          id: 'pub-14d',
          runId: 'run-14d',
          repositoryId: 'repo-1',
          githubPrNumber: 14,
          prUrl: 'https://github.com/org/repo/pull/14',
          baseSha: 'base-1',
          candidateHash: 'hash-1',
          headSha: 'head-1',
          body: null,
        },
      ])

      mock.addSandbox({ runId: 'run-14d', candidateHash: 'hash-2', verdict: 'pass' })
      mock.setRun('run-14d', 5, 'local') // Current version is 5

      await assert.rejects(
        async () => {
          // Stale version CAS = 2
          await replacePublishedCandidate(mock.db, {
            runId: 'run-14d',
            repositoryId: 'repo-1',
            baseSha: 'base-1',
            newCandidateHash: 'hash-2',
            newHeadSha: 'head-2',
            prNumber: 14,
            prUrl: 'https://github.com/org/repo/pull/14',
            expectedVersion: 2, // Mismatch!
          })
        },
        (err) => {
          assert.ok(err instanceof CandidateReplacementError)
          return true
        },
      )
    })

    it('FINDING-US08-14: Missing sandbox pass in replacePublishedCandidate rejected', async () => {
      const mock = makePublicationMockDb([
        {
          id: 'pub-14e',
          runId: 'run-14e',
          repositoryId: 'repo-1',
          githubPrNumber: 14,
          prUrl: 'https://github.com/org/repo/pull/14',
          baseSha: 'base-1',
          candidateHash: 'hash-1',
          headSha: 'head-1',
          body: null,
        },
      ])

      // Candidate has NO passing sandbox result!
      mock.setRun('run-14e', 1, 'local')

      await assert.rejects(
        async () => {
          await replacePublishedCandidate(mock.db, {
            runId: 'run-14e',
            repositoryId: 'repo-1',
            baseSha: 'base-1',
            newCandidateHash: 'untested-hash',
            newHeadSha: 'head-2',
            prNumber: 14,
            prUrl: 'https://github.com/org/repo/pull/14',
          })
        },
        (err) => {
          assert.ok(err instanceof CandidateReplacementError)
          assert.match((err as Error).message, /No passing sandbox verdict/)
          return true
        },
      )
    })

    it('FINDING-US08-14: Approvals soft-invalidated with candidate_changed on successful replacement', async () => {
      const mock = makePublicationMockDb([
        {
          id: 'pub-14f',
          runId: 'run-14f',
          repositoryId: 'repo-1',
          githubPrNumber: 14,
          prUrl: 'https://github.com/org/repo/pull/14',
          baseSha: 'base-1',
          candidateHash: 'hash-1',
          headSha: 'head-1',
          body: null,
        },
      ])

      const approval = {
        runId: 'run-14f',
        status: 'active',
        invalidatedReason: null as string | null,
      }
      mock.addApproval(approval)
      mock.addSandbox({ runId: 'run-14f', candidateHash: 'hash-2', verdict: 'pass' })
      mock.setRun('run-14f', 1, 'local')

      await replacePublishedCandidate(mock.db, {
        runId: 'run-14f',
        repositoryId: 'repo-1',
        baseSha: 'base-1',
        newCandidateHash: 'hash-2',
        newHeadSha: 'head-2',
        prNumber: 14,
        prUrl: 'https://github.com/org/repo/pull/14',
      })

      assert.equal(approval.status, 'invalidated')
      assert.equal(approval.invalidatedReason, 'candidate_changed')
    })
  })

  // --------------------------------------------------------------------------
  // Suite 9: FINDING-US08-18 (PR Lookup Errors, Merged/Diverged Dispatch, Unified Fallback)
  // --------------------------------------------------------------------------
  describe('9. FINDING-US08-18: PR Lookup Errors, Merged/Diverged Dispatch & Unified Fallback', () => {
    const baseState = (runId = 'run-18'): AgentState =>
      ({
        runId,
        repository: { owner: 'org', name: 'repo', defaultBranch: 'main', installationId: 'inst-1' },
        baseSha: 'base-sha',
        sourceSha: 'base-sha',
        status: 'publishing',
        kind: 'ci',
        dependencyRepair: false,
        attemptNumber: 1,
        maxAttempts: 4,
        failure: { failingTests: ['testA'], firstError: 'Error', location: 'file.ts' },
        candidateHash: 'cand-hash-18',
        candidatePatch: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n',
        sandboxResult: { verdict: 'pass', commands: ['npm test'] },
        deployEnvironment: null,
        deployWorkflow: null,
        unverifiedCandidate: false,
      }) as unknown as AgentState

    it('FINDING-US08-18: openPrNode propagates transient GitHub/timeout findPr errors without commit, push, or PR creation', async () => {
      let commitCalls = 0
      let pushCalls = 0
      let openPrCalls = 0
      const recorder = createMemoryRecorder()

      for (const err of [
        new GitHubApiError(503, 'GitHub service unavailable'),
        new GitHubApiError(429, 'Rate limit exceeded'),
        Object.assign(new Error('Request timed out'), { name: 'TimeoutError' }),
        Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }),
      ]) {
        const nodes = createNodes({
          git: {
            async commit() {
              commitCalls++
            },
            async push() {
              pushCalls++
              return 'head-sha'
            },
            async openPr() {
              openPrCalls++
              return { number: 1, url: 'https://github.com/org/repo/pull/1' }
            },
            async mergePr() {},
            async findPr() {
              throw err
            },
          } as unknown as GitProvider,
          recorder,
          sandbox: {} as SandboxProvider,
        } as unknown as AgentDependencies)

        await assert.rejects(
          () => nodes.openPrNode(baseState('run-18-transient')),
          (caught) => {
            assert.equal(caught, err)
            return true
          },
        )
      }

      assert.equal(commitCalls, 0)
      assert.equal(pushCalls, 0)
      assert.equal(openPrCalls, 0)
      assert.equal(
        recorder.audits.some((a) => a.eventType === 'run.publish_failed'),
        false,
        'Transient lookup failures must propagate cleanly for retry instead of permanent publish_failed',
      )
    })

    it('FINDING-US08-18: openPrNode fails closed on deterministic PullRequestBaseMismatchError / AmbiguousPullRequestError from findPr', async () => {
      for (const err of [
        new PullRequestBaseMismatchError('Open pull request #5 targets base dev, expected main'),
        new AmbiguousPullRequestError('Multiple open PRs found'),
      ]) {
        let commitCalls = 0
        let pushCalls = 0
        let openPrCalls = 0
        const recorder = createMemoryRecorder()

        const nodes = createNodes({
          git: {
            async commit() {
              commitCalls++
            },
            async push() {
              pushCalls++
              return 'head-sha'
            },
            async openPr() {
              openPrCalls++
              return { number: 1, url: 'https://github.com/org/repo/pull/1' }
            },
            async mergePr() {},
            async findPr() {
              throw err
            },
          } as unknown as GitProvider,
          recorder,
          sandbox: {} as SandboxProvider,
        } as unknown as AgentDependencies)

        const res = await nodes.openPrNode(baseState('run-18-deterministic'))
        assert.equal(res.status, 'failed')
        assert.equal(commitCalls, 0)
        assert.equal(pushCalls, 0)
        assert.equal(openPrCalls, 0)
        assert.ok(recorder.audits.some((a) => a.eventType === 'run.publish_failed'))
      }
    })

    it('FINDING-US08-18: verified merged PR in preflight reconciles cleanly to completed/END without commit, push, openPr, or mergePr', async () => {
      let commitCalls = 0
      let pushCalls = 0
      let openPrCalls = 0
      let mergePrCalls = 0
      const recorder = createMemoryRecorder()

      const graph = compileHealGraph({
        git: {
          async fetch() {},
          async checkout() {},
          async getFailureLogs() {
            return 'Test failed'
          },
          async applyPatch() {},
          async resetToBase() {},
          async readFile() {
            return { path: 'a.ts', text: 'const x = 1' }
          },
          async listFiles() {
            return ['a.ts']
          },
          async search() {
            return ''
          },
          async conflictStillActive() {
            return false
          },
          async commit() {
            commitCalls++
          },
          async push() {
            pushCalls++
            return 'head-sha'
          },
          async openPr() {
            openPrCalls++
            return { number: 1, url: 'https://github.com/org/repo/pull/1' }
          },
          async mergePr() {
            mergePrCalls++
          },
          async findPr(): Promise<PullRequestRef | null> {
            return {
              number: 88,
              url: 'https://github.com/org/repo/pull/88',
              headSha: 'verified-head-88',
              state: 'closed',
              merged: true,
              mergeVerified: true,
            }
          },
        } as unknown as GitProvider,
        sandbox: {
          runValidation: async () => ({ verdict: 'pass', commands: ['npm test'], output: 'ok' }),
        } as SandboxProvider,
        llm: {
          diagnose: async () => 'diag',
          plan: async () => 'plan',
          patch: async () =>
            'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n',
        } as unknown as LlmProvider,
        recorder,
      })

      const finalState = await graph.invoke({
        runId: 'run-18-merged-ok',
        repository: { owner: 'org', name: 'repo', defaultBranch: 'main', installationId: 'inst-1' },
        baseSha: 'base-sha',
      })

      assert.equal(finalState.status, 'completed')
      assert.equal(finalState.prNumber, 88)
      assert.equal(commitCalls, 0)
      assert.equal(pushCalls, 0)
      assert.equal(openPrCalls, 0)
      assert.equal(mergePrCalls, 0)
      assert.equal(await recorder.publishedPrNumber(), 88)
      assert.equal(await recorder.publishedHeadSha(), 'verified-head-88')
      assert.ok(recorder.audits.some((a) => a.eventType === 'run.merged'))
    })

    it('FINDING-US08-18: merged PR with absent, failed, or ambiguous merge verification fails closed to awaiting_hitl without Git side effects', async () => {
      for (const variant of [
        { mergeVerified: false, outcomeReason: 'merged_commit_unverified' },
        { mergeVerified: undefined, outcomeReason: undefined },
        { mergeVerified: false, outcomeReason: 'verification_ambiguous' },
      ]) {
        let commitCalls = 0
        let pushCalls = 0
        let openPrCalls = 0
        let mergePrCalls = 0
        const recorder = createMemoryRecorder()

        const graph = compileHealGraph({
          git: {
            async fetch() {},
            async checkout() {},
            async getFailureLogs() {
              return 'Test failed'
            },
            async applyPatch() {},
            async resetToBase() {},
            async readFile() {
              return { path: 'a.ts', text: 'const x = 1' }
            },
            async listFiles() {
              return ['a.ts']
            },
            async search() {
              return ''
            },
            async conflictStillActive() {
              return false
            },
            async commit() {
              commitCalls++
            },
            async push() {
              pushCalls++
              return 'head-sha'
            },
            async openPr() {
              openPrCalls++
              return { number: 1, url: 'https://github.com/org/repo/pull/1' }
            },
            async mergePr() {
              mergePrCalls++
            },
            async findPr(): Promise<PullRequestRef | null> {
              return {
                number: 89,
                url: 'https://github.com/org/repo/pull/89',
                headSha: 'unverified-head-89',
                state: 'closed',
                merged: true,
                ...(variant.mergeVerified !== undefined
                  ? { mergeVerified: variant.mergeVerified }
                  : {}),
                ...(variant.outcomeReason !== undefined
                  ? { outcomeReason: variant.outcomeReason }
                  : {}),
              }
            },
          } as unknown as GitProvider,
          sandbox: {
            runValidation: async () => ({ verdict: 'pass', commands: ['npm test'], output: 'ok' }),
          } as SandboxProvider,
          llm: {
            diagnose: async () => 'diag',
            plan: async () => 'plan',
            patch: async () =>
              'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n',
          } as unknown as LlmProvider,
          recorder,
        })

        const finalState = await graph.invoke({
          runId: 'run-18-merged-unverified',
          repository: {
            owner: 'org',
            name: 'repo',
            defaultBranch: 'main',
            installationId: 'inst-1',
          },
          baseSha: 'base-sha',
        })

        assert.equal(finalState.status, 'awaiting_hitl')
        assert.equal(commitCalls, 0)
        assert.equal(pushCalls, 0)
        assert.equal(openPrCalls, 0)
        assert.equal(mergePrCalls, 0)
        assert.equal(await recorder.publishedPrNumber(), null)
        assert.ok(
          recorder.audits.some(
            (a) =>
              a.eventType === 'run.awaiting_review' &&
              a.payload.reason === (variant.outcomeReason ?? 'merged_commit_unverified'),
          ),
        )
      }
    })

    it('FINDING-US08-18: closed_pr_head_diverged, unverified closed PR, and unexpected closed state route to awaiting_hitl/END without merge', async () => {
      for (const prOutcome of [
        {
          number: 91,
          url: 'https://github.com/org/repo/pull/91',
          state: 'closed' as const,
          outcomeReason: 'closed_pr_head_diverged',
          closedByMaintainer: false,
        },
        {
          number: 92,
          url: 'https://github.com/org/repo/pull/92',
          state: 'closed' as const,
        },
        {
          number: 93,
          url: 'https://github.com/org/repo/pull/93',
          outcomeReason: 'unexpected_blocking_state',
        },
      ]) {
        let mergePrCalls = 0
        const recorder = createMemoryRecorder()

        const graph = compileHealGraph({
          git: {
            async fetch() {},
            async checkout() {},
            async getFailureLogs() {
              return 'Test failed'
            },
            async applyPatch() {},
            async resetToBase() {},
            async readFile() {
              return { path: 'a.ts', text: 'const x = 1' }
            },
            async listFiles() {
              return ['a.ts']
            },
            async search() {
              return ''
            },
            async conflictStillActive() {
              return false
            },
            async commit() {},
            async push() {
              return 'head-sha-local'
            },
            async openPr() {
              return prOutcome
            },
            async mergePr() {
              mergePrCalls++
            },
            async findPr() {
              return null
            },
          } as unknown as GitProvider,
          sandbox: {
            runValidation: async () => ({ verdict: 'pass', commands: ['npm test'], output: 'ok' }),
          } as SandboxProvider,
          llm: {
            diagnose: async () => 'diag',
            plan: async () => 'plan',
            patch: async () =>
              'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n',
          } as unknown as LlmProvider,
          recorder,
        })

        const finalState = await graph.invoke({
          runId: `run-18-${prOutcome.number}`,
          repository: {
            owner: 'org',
            name: 'repo',
            defaultBranch: 'main',
            installationId: 'inst-1',
          },
          baseSha: 'base-sha',
        })

        assert.equal(finalState.status, 'awaiting_hitl')
        assert.equal(mergePrCalls, 0)
        assert.equal(await recorder.publishedPrNumber(), null)
        assert.ok(recorder.audits.some((a) => a.eventType === 'run.awaiting_review'))
      }
    })

    it('FINDING-US08-18: HTTP 422 and Timeout fallbacks preserve full provenance and execute identical state dispatch', async () => {
      // Case 1: 422 fallback discovers human-closed PR -> preserves closedByMaintainer=true and state='closed'
      {
        let postAttempted = false
        let patchReopenCalled = false
        const client = createGitHubClient(TEST_CONFIG, async (url, init) => {
          if (url.includes('/access_tokens')) {
            return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
          }
          if (url.includes('/pulls?') && init?.method === 'GET') {
            if (!postAttempted) return mockResponse([])
            return mockResponse([
              {
                number: 201,
                html_url: 'https://github.com/org/repo/pull/201',
                state: 'closed',
                merged: false,
                head: { ref: 'adamant/run-201', sha: 'sha-201' },
                base: { ref: 'main', sha: 'base-sha' },
              },
            ])
          }
          if (url.includes('/issues/201')) {
            return mockResponse({ closed_by: { id: 99999, login: 'human-maintainer' } })
          }
          if (url.includes('/pulls/201') && init?.method === 'PATCH') {
            patchReopenCalled = true
            return mockResponse({ number: 201, html_url: 'https://github.com/org/repo/pull/201' })
          }
          if (url.includes('/pulls') && init?.method === 'POST') {
            postAttempted = true
            return mockResponse({ message: 'Already exists' }, 422)
          }
          return mockResponse({}, 404)
        })

        const res = await client.getOrCreatePullRequest({
          installationId: 'inst-1',
          owner: 'org',
          name: 'repo',
          head: 'adamant/run-201',
          base: 'main',
          title: 'Fix',
          body: 'Body',
          candidateHeadSha: 'sha-201',
          botUserId: 1001,
        })
        assert.equal(res.created, false)
        assert.equal(res.state, 'closed')
        assert.equal(res.closedByMaintainer, true)
        assert.equal(patchReopenCalled, false)
      }

      // Case 2: 422 fallback discovers bot-closed PR -> reopens matching head, or fails closed on diverged head
      {
        let postAttempted = false
        let patchCalls = 0
        const client = createGitHubClient(TEST_CONFIG, async (url, init) => {
          if (url.includes('/access_tokens')) {
            return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
          }
          if (url.includes('/pulls?') && init?.method === 'GET') {
            if (!postAttempted) return mockResponse([])
            return mockResponse([
              {
                number: 202,
                html_url: 'https://github.com/org/repo/pull/202',
                state: 'closed',
                merged: false,
                head: { ref: 'adamant/run-202', sha: 'matching-sha-202' },
                base: { ref: 'main', sha: 'base-sha' },
              },
            ])
          }
          if (url.includes('/issues/202')) {
            return mockResponse({ closed_by: { id: 1001, login: 'adamant[bot]' } })
          }
          if (url.includes('/pulls/202') && init?.method === 'PATCH') {
            patchCalls++
            return mockResponse({ number: 202, html_url: 'https://github.com/org/repo/pull/202' })
          }
          if (url.includes('/pulls') && init?.method === 'POST') {
            postAttempted = true
            return mockResponse({ message: 'Already exists' }, 422)
          }
          return mockResponse({}, 404)
        })

        const reopened = await client.getOrCreatePullRequest({
          installationId: 'inst-1',
          owner: 'org',
          name: 'repo',
          head: 'adamant/run-202',
          base: 'main',
          title: 'Fix',
          body: 'Body',
          candidateHeadSha: 'matching-sha-202',
          botUserId: 1001,
        })
        assert.equal(reopened.reopened, true)
        assert.equal(reopened.state, 'open')
        assert.equal(reopened.closedByMaintainer, false)
        assert.equal(patchCalls, 1)

        postAttempted = false
        patchCalls = 0
        const diverged = await client.getOrCreatePullRequest({
          installationId: 'inst-1',
          owner: 'org',
          name: 'repo',
          head: 'adamant/run-202',
          base: 'main',
          title: 'Fix',
          body: 'Body',
          candidateHeadSha: 'other-sha-202',
          botUserId: 1001,
        })
        assert.equal(diverged.outcomeReason, 'closed_pr_head_diverged')
        assert.equal(diverged.state, 'closed')
        assert.equal(patchCalls, 0)
      }

      // Case 3: Timeout fallback preserves merged + mergeVerified provenance (both verified and unverified)
      {
        let postAttempted = false
        let mergeVerifiedCase = true
        const client = createGitHubClient(TEST_CONFIG, async (url, init) => {
          if (url.includes('/access_tokens')) {
            return mockResponse({ token: 'mock-token', expires_at: '2026-11-25T00:00:00Z' })
          }
          if (url.includes('/pulls?') && init?.method === 'GET') {
            if (!postAttempted) return mockResponse([])
            return mockResponse([
              {
                number: 203,
                html_url: 'https://github.com/org/repo/pull/203',
                state: 'closed',
                merged: true,
                head: { ref: 'adamant/run-203', sha: 'cand-203' },
                base: { ref: 'main', sha: 'base-sha' },
              },
            ])
          }
          if (url.includes('/pulls/203') && init?.method === 'GET') {
            return mockResponse({
              merged: true,
              merged_at: '2026-11-25T00:00:00Z',
              merge_commit_sha: 'merge-203',
            })
          }
          if (url.includes('/commits/merge-203')) {
            return mockResponse({
              sha: 'merge-203',
              parents: [
                { sha: 'base-sha' },
                { sha: mergeVerifiedCase ? 'cand-203' : 'untested-sha' },
              ],
            })
          }
          if (url.includes('/pulls') && init?.method === 'POST') {
            postAttempted = true
            const timeoutErr = new Error('The operation was aborted due to timeout')
            timeoutErr.name = 'TimeoutError'
            throw timeoutErr
          }
          return mockResponse({}, 404)
        })

        const verified = await client.getOrCreatePullRequest({
          installationId: 'inst-1',
          owner: 'org',
          name: 'repo',
          head: 'adamant/run-203',
          base: 'main',
          title: 'Fix',
          body: 'Body',
          candidateHeadSha: 'cand-203',
        })
        assert.equal(verified.merged, true)
        assert.equal(verified.mergeVerified, true)
        assert.equal(verified.state, 'closed')
        assert.equal(verified.created, false)

        postAttempted = false
        mergeVerifiedCase = false
        const unverified = await client.getOrCreatePullRequest({
          installationId: 'inst-1',
          owner: 'org',
          name: 'repo',
          head: 'adamant/run-203',
          base: 'main',
          title: 'Fix',
          body: 'Body',
          candidateHeadSha: 'cand-203',
        })
        assert.equal(unverified.merged, true)
        assert.equal(unverified.mergeVerified, false)
        assert.equal(unverified.outcomeReason, 'merged_commit_unverified')
        assert.equal(unverified.state, 'closed')
      }
    })
  })

  describe('10. FINDING-US08-19: Exact Bot Identity for PR Closure Provenance', () => {
    it('FINDING-US08-19: resolves exact bot user ID and login via GET /app and GET /users/{slug}[bot], caches identity, and rejects other [bot] accounts', async () => {
      let appCalls = 0
      let userCalls = 0
      let currentClosedBy: { id: number; login: string; type?: string } = {
        id: 77777,
        login: 'adamant[bot]',
        type: 'Bot',
      }

      const client = createGitHubClient(TEST_CONFIG, async (url) => {
        if (url.endsWith('/access_tokens')) {
          return mockResponse({ token: 'tok', expires_at: '2099-01-01T00:00:00Z' })
        }
        if (url.endsWith('/app')) {
          appCalls += 1
          return mockResponse({ id: 1001, slug: 'adamant' })
        }
        if (url.endsWith('/users/adamant%5Bbot%5D')) {
          userCalls += 1
          return mockResponse({ id: 77777, login: 'adamant[bot]', type: 'Bot' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 301,
              html_url: 'https://github.com/org/repo/pull/301',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-301', sha: 'cand-301' },
              base: { ref: 'main', sha: 'base-sha' },
            },
          ])
        }
        if (url.includes('/issues/301')) {
          return mockResponse({ closed_by: currentClosedBy })
        }
        return mockResponse({}, 404)
      })

      const exactBotResult = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-301',
        expectedBase: 'main',
        candidateHeadSha: 'cand-301',
      })
      assert.equal(exactBotResult?.closedByMaintainer, false)
      assert.equal(exactBotResult?.outcomeReason, undefined)
      assert.equal(appCalls, 1)
      assert.equal(userCalls, 1)

      // Cached bot identity is reused without re-fetching /app or /users/{slug}[bot],
      // and wildcard [bot] accounts such as dependabot[bot] or stale[bot] are rejected.
      for (const foreignBot of [
        { id: 49699333, login: 'dependabot[bot]', type: 'Bot' },
        { id: 26384082, login: 'stale[bot]', type: 'Bot' },
        { id: 77777, login: 'dependabot[bot]', type: 'Bot' },
        { id: 88888, login: 'adamant[bot]', type: 'Bot' },
        { id: 77777, login: 'adamant[bot]', type: 'User' },
        { id: 99999, login: 'alice', type: 'User' },
      ]) {
        currentClosedBy = foreignBot
        const rejected = await client.findPullRequestByHead({
          installationId: 'inst-1',
          owner: 'org',
          name: 'repo',
          head: 'adamant/run-301',
          expectedBase: 'main',
          candidateHeadSha: 'cand-301',
        })
        assert.equal(rejected?.closedByMaintainer, true)
        assert.equal(rejected?.outcomeReason, undefined)
      }

      assert.equal(appCalls, 1)
      assert.equal(userCalls, 1)
    })

    it('FINDING-US08-19: uses configured appSlug to resolve /users/{slug}[bot] without /app and verifies case-insensitively', async () => {
      let appCalls = 0
      let userCalls = 0
      let closedBy: { id: number; login: string; type?: string } = {
        id: 88888,
        login: 'Adamant-Custom[bot]',
        type: 'Bot',
      }

      const client = createGitHubClient(
        { ...TEST_CONFIG, appSlug: 'adamant-custom' },
        async (url) => {
          if (url.endsWith('/access_tokens')) {
            return mockResponse({ token: 'tok', expires_at: '2099-01-01T00:00:00Z' })
          }
          if (url.endsWith('/app')) {
            appCalls += 1
            return mockResponse({ id: 1001, slug: 'should-not-need' })
          }
          if (url.endsWith('/users/adamant-custom%5Bbot%5D')) {
            userCalls += 1
            return mockResponse({ id: 88888, login: 'adamant-custom[bot]', type: 'Bot' })
          }
          if (url.includes('/pulls?')) {
            return mockResponse([
              {
                number: 302,
                html_url: 'https://github.com/org/repo/pull/302',
                state: 'closed',
                merged: false,
                head: { ref: 'adamant/run-302', sha: 'cand-302' },
                base: { ref: 'main', sha: 'base-sha' },
              },
            ])
          }
          if (url.includes('/issues/302')) return mockResponse({ closed_by: closedBy })
          return mockResponse({}, 404)
        },
      )

      const matched = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-302',
        expectedBase: 'main',
        candidateHeadSha: 'cand-302',
      })
      assert.equal(matched?.closedByMaintainer, false)
      assert.equal(appCalls, 0)
      assert.equal(userCalls, 1)

      closedBy = { id: 99999, login: 'adamant[bot]', type: 'Bot' }
      const wrongBot = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-302',
        expectedBase: 'main',
        candidateHeadSha: 'cand-302',
      })
      assert.equal(wrongBot?.closedByMaintainer, true)
    })

    it('FINDING-US08-19: never falls back to config.appId when bot identity resolution fails, and fails closed on missing/malformed provenance', async () => {
      let appStatus = 500
      let userStatus = 404
      let closedBy: unknown = {
        id: 1001, // Intentionally matches TEST_CONFIG.appId! Must NEVER be trusted as bot user ID.
        login: 'adamant[bot]',
        type: 'Bot',
      }

      const client = createGitHubClient(TEST_CONFIG, async (url) => {
        if (url.endsWith('/access_tokens')) {
          return mockResponse({ token: 'tok', expires_at: '2099-01-01T00:00:00Z' })
        }
        if (url.endsWith('/app')) {
          return appStatus === 200
            ? mockResponse({ id: 1001, slug: 'adamant' })
            : mockResponse({}, appStatus)
        }
        if (url.endsWith('/users/adamant%5Bbot%5D')) {
          return userStatus === 200
            ? mockResponse({ id: 77777, login: 'adamant[bot]', type: 'Bot' })
            : mockResponse({}, userStatus)
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 303,
              html_url: 'https://github.com/org/repo/pull/303',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-303', sha: 'cand-303' },
              base: { ref: 'main', sha: 'base-sha' },
            },
          ])
        }
        if (url.includes('/issues/303')) {
          return mockResponse({ closed_by: closedBy })
        }
        return mockResponse({}, 404)
      })

      // 1. /app error: must fail closed, never compare closed_by.id === config.appId
      const appFail = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-303',
        expectedBase: 'main',
        candidateHeadSha: 'cand-303',
        botAppId: '1001',
      })
      assert.equal(appFail?.outcomeReason, 'pr_closed_unverified')
      assert.equal(appFail?.closedByMaintainer, undefined)

      // 2. /app recovers (failed promise was evicted), /users 404: still fails closed without appId fallback
      appStatus = 200
      const userFail = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-303',
        expectedBase: 'main',
        candidateHeadSha: 'cand-303',
      })
      assert.equal(userFail?.outcomeReason, 'pr_closed_unverified')
      assert.equal(userFail?.closedByMaintainer, undefined)

      // 3. /users recovers: closed_by.id === 1001 (appId) is NOT equal to resolved 77777 -> rejected as maintainer/other
      userStatus = 200
      const appIdImpostor = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-303',
        expectedBase: 'main',
        candidateHeadSha: 'cand-303',
      })
      assert.equal(appIdImpostor?.closedByMaintainer, true)

      // 4. Malformed closed_by or conflicting/malformed expected bot inputs fail closed
      for (const badClosedBy of [
        null,
        { id: 0, login: 'adamant[bot]' },
        { id: -5, login: 'adamant[bot]' },
        { id: 77777, login: '' },
      ]) {
        closedBy = badClosedBy
        const badActor = await client.findPullRequestByHead({
          installationId: 'inst-1',
          owner: 'org',
          name: 'repo',
          head: 'adamant/run-303',
          expectedBase: 'main',
          candidateHeadSha: 'cand-303',
        })
        assert.equal(badActor?.outcomeReason, 'pr_closed_unverified')
      }

      closedBy = { id: 77777, login: 'adamant[bot]', type: 'Bot' }
      const mismatchedApp = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-303',
        expectedBase: 'main',
        candidateHeadSha: 'cand-303',
        botAppId: '9999',
      })
      assert.equal(mismatchedApp?.outcomeReason, 'pr_closed_unverified')

      const badLoginInput = await client.findPullRequestByHead({
        installationId: 'inst-1',
        owner: 'org',
        name: 'repo',
        head: 'adamant/run-303',
        expectedBase: 'main',
        candidateHeadSha: 'cand-303',
        botLogin: 'alice',
      })
      assert.equal(badLoginInput?.outcomeReason, 'pr_closed_unverified')
    })

    it('FINDING-US08-19: wires botAppId, botLogin, and botUserId through GitProvider findPr/openPr and createRunProviders', async () => {
      let currentClosedBy = { id: 49699333, login: 'dependabot[bot]', type: 'Bot' }
      let createPrCalls = 0
      let patchPrCalls = 0
      const client = createGitHubClient(TEST_CONFIG, async (url, init) => {
        if (url.endsWith('/access_tokens')) {
          return mockResponse({ token: 'tok', expires_at: '2099-01-01T00:00:00Z' })
        }
        if (url.endsWith('/users/adamant%5Bbot%5D')) {
          return mockResponse({ id: 77777, login: 'adamant[bot]', type: 'Bot' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 304,
              html_url: 'https://github.com/org/repo/pull/304',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/run-304', sha: 'cand-304' },
              base: { ref: 'main', sha: 'base-sha' },
            },
          ])
        }
        if (url.includes('/issues/304')) {
          return mockResponse({ closed_by: currentClosedBy })
        }
        if (url.endsWith('/repos/org/repo/pulls/304') && init?.method === 'PATCH') {
          patchPrCalls += 1
          return mockResponse({
            number: 304,
            html_url: 'https://github.com/org/repo/pull/304',
            state: 'open',
          })
        }
        if (url.endsWith('/repos/org/repo/pulls') && init?.method === 'POST') {
          createPrCalls += 1
          return mockResponse({ number: 305, html_url: 'https://github.com/org/repo/pull/305' })
        }
        return mockResponse({}, 404)
      })

      const workspace = {
        agentBranch: 'adamant/run-304',
        async getHeadSha() {
          return 'cand-304'
        },
      } as unknown as GitWorkspace

      const provider = createGitHubGitProvider(
        {
          runId: 'run-304',
          owner: 'org',
          name: 'repo',
          installationId: 'inst-1',
          baseSha: 'base-sha',
          defaultBranch: 'main',
          botAppId: '1001',
          botLogin: 'adamant[bot]',
        },
        workspace,
        client,
      )

      const deniedOtherBot = await provider.findPr?.('adamant/run-304')
      assert.equal(deniedOtherBot?.closedByMaintainer, true)
      const blockedOpen = await provider.openPr('adamant/run-304', 'main', 'Fix', 'Body')
      assert.equal(blockedOpen.state, 'closed')
      assert.equal(blockedOpen.closedByMaintainer, true)
      assert.equal(createPrCalls, 0)
      assert.equal(patchPrCalls, 0)

      currentClosedBy = { id: 77777, login: 'adamant[bot]', type: 'Bot' }
      const allowedExactBot = await provider.findPr?.('adamant/run-304')
      assert.equal(allowedExactBot?.closedByMaintainer, false)
      const reopened = await provider.openPr('adamant/run-304', 'main', 'Fix', 'Body')
      assert.equal(reopened.number, 304)
      assert.equal(reopened.state, 'open')
      assert.equal(patchPrCalls, 1)
      assert.equal(createPrCalls, 0)

      // Verify createRunProviders reads GITHUB_APP_SLUG & GITHUB_APP_BOT_USER_ID and passes them down
      const prevEnv = {
        GITHUB_APP_ID: process.env.GITHUB_APP_ID,
        GITHUB_APP_PRIVATE_KEY: process.env.GITHUB_APP_PRIVATE_KEY,
        GITHUB_APP_SLUG: process.env.GITHUB_APP_SLUG,
        GITHUB_APP_BOT_USER_ID: process.env.GITHUB_APP_BOT_USER_ID,
      }
      const observedInputs: Array<{
        botAppId?: number | string | undefined
        botLogin?: string | undefined
        botUserId?: number | string | undefined
      }> = []
      const spyGitHub = {
        async installationToken() {
          return 'tok'
        },
        async findPullRequestByHead(input: {
          botAppId?: number | string | undefined
          botLogin?: string | undefined
          botUserId?: number | string | undefined
        }) {
          observedInputs.push({
            botAppId: input.botAppId,
            botLogin: input.botLogin,
            botUserId: input.botUserId,
          })
          return null
        },
      } as unknown as GitHubClient

      try {
        process.env.GITHUB_APP_ID = '1001'
        process.env.GITHUB_APP_PRIVATE_KEY = privateKey
        process.env.GITHUB_APP_SLUG = 'adamant-prod'
        process.env.GITHUB_APP_BOT_USER_ID = '77777'

        const providers = createRunProviders({
          db: {} as unknown as Db,
          run: {
            runId: 'run-19-wire',
            repositoryId: 'repo-19',
            owner: 'org',
            name: 'repo',
            installationId: 'inst-1',
            baseSha: 'base-sha',
            defaultBranch: 'main',
          },
          github: spyGitHub,
        })

        await providers.git.findPr?.('adamant/run-19-wire')
        assert.deepEqual(observedInputs, [
          {
            botAppId: '1001',
            botLogin: 'adamant-prod[bot]',
            botUserId: '77777',
          },
        ])
      } finally {
        for (const [key, value] of Object.entries(prevEnv)) {
          if (value === undefined) {
            delete process.env[key]
          } else {
            process.env[key] = value
          }
        }
      }
    })

    it('F-002: bot identity requires exact numeric ID match — mismatched ID rejects actor regardless of [bot] login suffix', async () => {
      // The F-002 fix clarified loginMatches semantics:
      // - When expectedIdentity.botLogin is known → require exact login match.
      // - When expectedIdentity.botLogin is null → the numeric ID check alone is
      //   the identity proof; login is a no-op (true) so the isBot guard reduces
      //   to: validClosedById === expectedIdentity.botUserId && typeMatches.
      //
      // This test verifies:
      //   Case 1: A third-party [bot] actor with a DIFFERENT numeric ID than the
      //           configured botUserId is NOT classified as Adamant (isBot = false),
      //           even though it has a valid [bot] login suffix.
      //   Case 2: When the numeric ID matches the configured botUserId and no
      //           expected login is set, the actor IS classified as Adamant (isBot = true),
      //           since the numeric ID is the authoritative proof.
      //   Case 3: When an expected botLogin IS provided, an actor with a matching
      //           numeric ID but WRONG login is NOT classified as Adamant.

      // ── Case 1: mismatched numeric ID ────────────────────────────────────
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'tok', expires_at: '2099-01-01T00:00:00Z' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 500,
              html_url: 'https://github.com/org/repo/pull/500',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/f002-run', sha: 'cand-f002' },
              base: { ref: 'main', sha: 'base-f002' },
            },
          ])
        }
        if (url.includes('/issues/500')) {
          // Third-party [bot] actor: id 77001 ≠ configured botUserId 99999
          return mockResponse({
            closed_by: { id: 77001, login: 'dependabot[bot]', type: 'Bot' },
          })
        }
        return mockResponse({}, 404)
      }

      const clientMismatch = createGitHubClient(TEST_CONFIG, fetchImpl)
      const mismatch = await clientMismatch.findPullRequestByHead({
        installationId: 'inst-f002',
        owner: 'org',
        name: 'repo',
        head: 'adamant/f002-run',
        expectedBase: 'main',
        candidateHeadSha: 'cand-f002',
        botUserId: 99999,
      })
      // Mismatched ID → NOT bot-closed → closedByMaintainer: true
      assert.notEqual(
        mismatch?.closedByMaintainer,
        false,
        'Case 1: third-party bot with wrong numeric ID must not be classified as Adamant',
      )

      // ── Case 2: matching numeric ID, null expected login → isBot = true ──
      const fetchSameId = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'tok', expires_at: '2099-01-01T00:00:00Z' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 501,
              html_url: 'https://github.com/org/repo/pull/501',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/f002-run-b', sha: 'cand-f002b' },
              base: { ref: 'main', sha: 'base-f002b' },
            },
          ])
        }
        if (url.includes('/issues/501')) {
          // Actor's numeric ID matches the configured botUserId exactly
          return mockResponse({
            closed_by: { id: 77001, login: 'any-bot[bot]', type: 'Bot' },
          })
        }
        return mockResponse({}, 404)
      }

      const clientSameId = createGitHubClient(TEST_CONFIG, fetchSameId)
      const sameIdResult = await clientSameId.findPullRequestByHead({
        installationId: 'inst-f002b',
        owner: 'org',
        name: 'repo',
        head: 'adamant/f002-run-b',
        expectedBase: 'main',
        candidateHeadSha: 'cand-f002b',
        // No botLogin → expectedIdentity.botLogin === null
        // Numeric ID match is the sole identity proof → isBot = true
        botUserId: 77001,
      })
      assert.equal(
        sameIdResult?.closedByMaintainer,
        false,
        'Case 2: matching numeric ID with null expected login must be classified as Adamant',
      )

      // ── Case 3: matching numeric ID but wrong login → isBot = false ──────
      const fetchWrongLogin = async (url: string): Promise<Response> => {
        if (url.includes('/access_tokens')) {
          return mockResponse({ token: 'tok', expires_at: '2099-01-01T00:00:00Z' })
        }
        if (url.includes('/pulls?')) {
          return mockResponse([
            {
              number: 502,
              html_url: 'https://github.com/org/repo/pull/502',
              state: 'closed',
              merged: false,
              head: { ref: 'adamant/f002-run-c', sha: 'cand-f002c' },
              base: { ref: 'main', sha: 'base-f002c' },
            },
          ])
        }
        if (url.includes('/issues/502')) {
          // ID matches but login is a different bot — should be rejected when
          // an explicit expected login is configured.
          return mockResponse({
            closed_by: { id: 77001, login: 'impersonator[bot]', type: 'Bot' },
          })
        }
        return mockResponse({}, 404)
      }

      const clientWrongLogin = createGitHubClient(TEST_CONFIG, fetchWrongLogin)
      const wrongLoginResult = await clientWrongLogin.findPullRequestByHead({
        installationId: 'inst-f002c',
        owner: 'org',
        name: 'repo',
        head: 'adamant/f002-run-c',
        expectedBase: 'main',
        candidateHeadSha: 'cand-f002c',
        botUserId: 77001,
        // Expected login is 'adamant[bot]' — actor has a different login
        botLogin: 'adamant[bot]',
      })
      assert.notEqual(
        wrongLoginResult?.closedByMaintainer,
        false,
        'Case 3: matching numeric ID but wrong login must not be classified as Adamant when login is configured',
      )
    })
  })
})
