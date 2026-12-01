import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import * as http from 'node:http'
import { after, before, describe, it } from 'node:test'
import {
  isTransientInfrastructureError,
  publicRunReason,
} from '../../server/agent/public-errors.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { createGitHubClient, GitHubApiError } from '../../server/worker/github.ts'
import { hitlMergeStep } from '../../server/worker/index.ts'
import { type HitlMergeInput } from '../../server/worker/runs.ts'

const HEAD_SHA = 'a'.repeat(40)
const BASE_SHA = 'b'.repeat(40)
const RUN_ID = '00000000-0000-4000-8000-000000000808'
const STUB_API_BASE = 'https://api.github.e7.test'

describe('E7 US-08 — GitHub API Outage and Recovery', () => {
  let server: http.Server
  let baseUrl = ''
  let mintMode: 'ok' | '503_once' = 'ok'
  let postPullCount = 0
  let existingPrs: Array<Record<string, unknown>> = []

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

  before(async () => {
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const bodyStr = Buffer.concat(chunks).toString('utf8')

      if (req.method === 'POST' && url.pathname === '/app/installations/99/access_tokens') {
        if (mintMode === '503_once') {
          mintMode = 'ok'
          res
            .writeHead(503, { 'content-type': 'application/json' })
            .end(JSON.stringify({ message: 'unavailable' }))
          return
        }
        res.writeHead(201, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            token: 'ghs_test_ephemeral_token_0001',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          }),
        )
        return
      }

      if (req.method === 'GET' && url.pathname === '/users/adamant%5Bbot%5D') {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ id: 555, login: 'adamant[bot]', type: 'Bot' }))
        return
      }

      if (req.method === 'GET' && url.pathname === '/repos/octo/repo/pulls') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(existingPrs))
        return
      }

      if (req.method === 'POST' && url.pathname === '/repos/octo/repo/pulls') {
        postPullCount += 1
        const payload = JSON.parse(bodyStr) as { head: string; base: string }
        const pr = {
          number: 77,
          html_url: 'https://github.com/octo/repo/pull/77',
          state: 'open',
          merged_at: null,
          user: { id: 555, login: 'adamant[bot]', type: 'Bot' },
          head: { ref: payload.head, sha: HEAD_SHA, repo: { full_name: 'octo/repo' } },
          base: { ref: payload.base, sha: BASE_SHA },
        }
        existingPrs = [pr]
        res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify(pr))
        return
      }

      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number }
        baseUrl = `http://127.0.0.1:${addr.port}`
        resolve()
      })
    })
  })

  after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    )
  })

  it('classifies transient GitHub 429/5xx vs non-transient 401/403/404/422 errors safely', () => {
    assert.equal(isTransientInfrastructureError(new GitHubApiError(429, 'rate limit')), true)
    assert.equal(isTransientInfrastructureError(new GitHubApiError(502, 'bad gateway')), true)
    assert.equal(isTransientInfrastructureError(new GitHubApiError(503, 'unavailable')), true)
    assert.equal(isTransientInfrastructureError(new GitHubApiError(401, 'bad creds')), false)
    assert.equal(isTransientInfrastructureError(new GitHubApiError(403, 'forbidden')), false)
    assert.equal(isTransientInfrastructureError(new GitHubApiError(404, 'missing')), false)
    assert.equal(isTransientInfrastructureError(new GitHubApiError(422, 'invalid')), false)

    assert.match(publicRunReason(new GitHubApiError(429, 'secret')), /rate limit/i)
    assert.match(publicRunReason(new GitHubApiError(403, 'secret')), /refused access/i)
  })

  it('drops failed token mint cache on 503 and reconciles PR after response TimeoutError without duplicates', async () => {
    existingPrs = []
    postPullCount = 0
    mintMode = '503_once'

    const injector = createTestFaultInjector([
      {
        checkpoint: 'github.api.request',
        operation: 'createPullRequest_post_ack',
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => Object.assign(new Error('response read timeout'), { name: 'TimeoutError' }),
        },
      },
    ])

    // The client only accepts a public https base URL, so requests are addressed to one and
    // routed to the local stub server here.
    const client = createGitHubClient(
      {
        appId: '101',
        privateKey: privatePem,
        apiBaseUrl: STUB_API_BASE,
        botUserId: '555',
      },
      async (url, init) => {
        const res = await fetch(String(url).replace(STUB_API_BASE, baseUrl), init)
        if (init?.method === 'POST' && String(url).endsWith('/repos/octo/repo/pulls')) {
          // Simulates timeout AFTER GitHub already persisted the PR
          await injector.check('github.api.request', { operation: 'createPullRequest_post_ack' })
        }
        return res
      },
    )

    // 1. Transient 503 during token mint fails cleanly and does NOT cache poisoned mint promise
    await assert.rejects(
      () => client.installationToken('99'),
      (err: unknown) => err instanceof GitHubApiError && err.status === 503,
    )

    // 2. Subsequent mint + getOrCreatePullRequest recovers; POST response times out AFTER server created PR #77 -> fallback reconciles #77
    const pr = await client.getOrCreatePullRequest({
      installationId: '99',
      owner: 'octo',
      name: 'repo',
      head: `adamant/${RUN_ID}`,
      base: 'main',
      title: 'fix: math bug',
      body: 'evidence',
      candidateHeadSha: HEAD_SHA,
      botLogin: 'adamant[bot]',
    })

    assert.equal(postPullCount, 1)
    assert.equal(pr.number, 77)
    assert.equal(pr.created, false)
    assert.equal(pr.state, 'open')
    assert.equal(injector.summary().fired, 1)
  })

  it('reconciles merged PR on merge API timeout and reverts claim cleanly on pre-merge outage in hitlMergeStep', async () => {
    const mergeInput: HitlMergeInput = {
      runId: RUN_ID,
      installationId: '99',
      owner: 'octo',
      name: 'repo',
      prNumber: 77,
      headRef: `adamant/${RUN_ID}`,
      headSha: HEAD_SHA,
      candidateHash: 'c'.repeat(64),
      baseSha: BASE_SHA,
    }

    // Scenario A: merge timeout lands AFTER GitHub merged the approved PR -> settles without reverting
    let settled = 0
    let revertedA = 0
    let remoteMergedA = false
    await hitlMergeStep(
      { runId: RUN_ID },
      { logger: { info: () => {} } },
      {
        claimForMerge: async () => mergeInput,
        settleHitlMerge: async () => {
          settled += 1
        },
        revertClaim: async () => {
          revertedA += 1
        },
        mergePr: async () => {
          remoteMergedA = true
          throw Object.assign(new Error('socket timed out waiting for merge response'), {
            name: 'TimeoutError',
          })
        },
        pullRequestState: async () => ({
          state: remoteMergedA ? 'closed' : 'open',
          merged: remoteMergedA,
          headRef: `adamant/${RUN_ID}`,
          headSha: HEAD_SHA,
          headRepoFullName: 'octo/repo',
        }),
      },
    )
    assert.equal(settled, 1)
    assert.equal(revertedA, 0)

    // Scenario B: GitHub 503 before merge completes -> reverts publishing claim cleanly & throws for bounded retry
    let revertedB = 0
    let settledB = 0
    await assert.rejects(
      () =>
        hitlMergeStep(
          { runId: RUN_ID },
          { logger: { info: () => {} } },
          {
            claimForMerge: async () => mergeInput,
            settleHitlMerge: async () => {
              settledB += 1
            },
            revertClaim: async () => {
              revertedB += 1
            },
            mergePr: async () => {
              throw new GitHubApiError(503, 'GitHub unavailable')
            },
            pullRequestState: async () => ({
              state: 'open',
              merged: false,
              headRef: `adamant/${RUN_ID}`,
              headSha: HEAD_SHA,
              headRepoFullName: 'octo/repo',
            }),
          },
        ),
      (err: unknown) => err instanceof GitHubApiError && err.status === 503,
    )
    assert.equal(revertedB, 1)
    assert.equal(settledB, 0)
  })
})
