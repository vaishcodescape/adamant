import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  GitHubApiError,
  createGitHubClient,
  privateKeyProblem,
  readGitHubAppConfig,
  type FetchLike,
} from '../../server/worker/github.ts'

const { privateKey: TEST_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('server/worker/github configuration and client edge cases', () => {
  it('validates PEM private keys and parses readGitHubAppConfig env vars', () => {
    assert.equal(privateKeyProblem(TEST_PEM), null)
    assert.match(privateKeyProblem('SHA256:abc123') ?? '', /SHA256 fingerprint/)
    assert.match(privateKeyProblem('not-a-pem') ?? '', /not a PEM private key/)

    assert.equal(readGitHubAppConfig({}), null)
    const parsed = readGitHubAppConfig({
      GITHUB_APP_ID: '12345',
      GITHUB_APP_PRIVATE_KEY: TEST_PEM.replace(/\n/g, '\\n'),
      GITHUB_API_URL: 'https://ghe.example.com/api/v3',
      GITHUB_APP_SLUG: 'adamant-bot',
      GITHUB_APP_BOT_USER_ID: '999',
    })
    assert.deepEqual(parsed, {
      appId: '12345',
      privateKey: TEST_PEM,
      apiBaseUrl: 'https://ghe.example.com/api/v3',
      appSlug: 'adamant-bot',
      botUserId: '999',
    })
  })

  it('handles branchHead 200, 404 null, and 500 GitHubApiError', async () => {
    const fetchMock: FetchLike = async (url) => {
      if (url.endsWith('/access_tokens')) {
        return jsonResponse({
          token: 'ghs_test_token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        })
      }
      if (url.endsWith('/branches/main')) {
        return jsonResponse({ commit: { sha: 'abc123' } })
      }
      if (url.endsWith('/branches/missing')) {
        return jsonResponse({ message: 'Branch not found' }, 404)
      }
      return jsonResponse({ message: 'Server error' }, 500)
    }

    const client = createGitHubClient({ appId: '42', privateKey: TEST_PEM }, fetchMock)
    assert.equal(
      await client.branchHead({
        installationId: '7',
        owner: 'org',
        name: 'repo',
        branch: 'main',
      }),
      'abc123',
    )
    assert.equal(
      await client.branchHead({
        installationId: '7',
        owner: 'org',
        name: 'repo',
        branch: 'missing',
      }),
      null,
    )
    await assert.rejects(
      () =>
        client.branchHead({
          installationId: '7',
          owner: 'org',
          name: 'repo',
          branch: 'broken',
        }),
      (err: unknown) => err instanceof GitHubApiError && err.status === 500,
    )
  })

  it('verifies standard merge, rebase merge, squash fallback, and failure modes', async () => {
    const routes = new Map<string, Response | (() => Response)>()
    const fetchMock: FetchLike = async (url) => {
      if (url.endsWith('/access_tokens')) {
        return jsonResponse({
          token: 'ghs_merge_token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        })
      }
      const path = new URL(url).pathname
      const hit = routes.get(path)
      if (!hit) return jsonResponse({ message: `Unmocked ${path}` }, 404)
      return typeof hit === 'function' ? hit() : hit.clone()
    }

    const client = createGitHubClient({ appId: '42', privateKey: TEST_PEM }, fetchMock)

    // 1. PR not merged
    routes.set('/repos/org/repo/pulls/1', jsonResponse({ merged: false, merged_at: null }))
    const unmerged = await client.verifyMergedPullRequest({
      installationId: '1',
      owner: 'org',
      name: 'repo',
      prNumber: 1,
      candidateHeadSha: 'cand1',
      baseSha: 'base0',
    })
    assert.deepEqual(unmerged, { verified: false, strategy: 'unknown', reason: 'pr_not_merged' })

    // 2. Two-parent standard merge verified cleanly
    routes.set(
      '/repos/org/repo/pulls/2',
      jsonResponse({ merged: true, merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: 'merge2' }),
    )
    routes.set(
      '/repos/org/repo/commits/merge2',
      jsonResponse({ sha: 'merge2', parents: [{ sha: 'base0' }, { sha: 'cand2' }] }),
    )
    const std = await client.verifyMergedPullRequest({
      installationId: '1',
      owner: 'org',
      name: 'repo',
      prNumber: 2,
      candidateHeadSha: 'cand2',
      baseSha: 'base0',
    })
    assert.deepEqual(std, { verified: true, strategy: 'merge' })

    // 3. Single-parent rebase verified via candidateCommits tree comparison
    routes.set(
      '/repos/org/repo/pulls/3',
      jsonResponse({ merged: true, merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: 'reb3' }),
    )
    routes.set(
      '/repos/org/repo/commits/reb3',
      jsonResponse({ sha: 'reb3', parents: [{ sha: 'base0' }], tree: { sha: 'tree_abc' } }),
    )
    const rebased = await client.verifyMergedPullRequest({
      installationId: '1',
      owner: 'org',
      name: 'repo',
      prNumber: 3,
      candidateHeadSha: 'cand3',
      baseSha: 'base0',
      candidateCommits: [{ sha: 'cand3', treeSha: 'tree_abc' }],
    })
    assert.deepEqual(rebased, { verified: true, strategy: 'rebase' })

    // 4. Single-parent squash merge fallback when no candidateCommits provided
    routes.set(
      '/repos/org/repo/pulls/4',
      jsonResponse({ merged: true, merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: 'sq4' }),
    )
    routes.set(
      '/repos/org/repo/commits/sq4',
      jsonResponse({
        sha: 'sq4',
        parents: [{ sha: 'base0' }],
        commit: { message: 'fix: resolve issue (#4)' },
        tree: { sha: 'tree-cand4' },
      }),
    )
    routes.set(
      '/repos/org/repo/commits/cand4',
      jsonResponse({ sha: 'cand4', tree: { sha: 'tree-cand4' } }),
    )
    routes.set(
      '/repos/org/repo/compare/base0...sq4',
      jsonResponse({ files: [{ filename: 'a.ts', status: 'modified', patch: '+ok' }] }),
    )
    const squashed = await client.verifyMergedPullRequest({
      installationId: '1',
      owner: 'org',
      name: 'repo',
      prNumber: 4,
      candidateHeadSha: 'cand4',
      baseSha: 'base0',
      candidateDiff: '+ok',
    })
    assert.deepEqual(squashed, { verified: true, strategy: 'squash' })

    // 5. Inverted parent order fails closed
    routes.set(
      '/repos/org/repo/pulls/5',
      jsonResponse({ merged: true, merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: 'inv5' }),
    )
    routes.set(
      '/repos/org/repo/commits/inv5',
      jsonResponse({ sha: 'inv5', parents: [{ sha: 'cand5' }, { sha: 'other' }] }),
    )
    const inverted = await client.verifyMergedPullRequest({
      installationId: '1',
      owner: 'org',
      name: 'repo',
      prNumber: 5,
      candidateHeadSha: 'cand5',
      baseSha: 'base0',
    })
    assert.deepEqual(inverted, {
      verified: false,
      strategy: 'merge',
      reason: 'inverted_parent_order',
    })

    // 6. Unexpected parent count (3-way octopus merge) fails closed
    routes.set(
      '/repos/org/repo/pulls/6',
      jsonResponse({ merged: true, merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: 'oct6' }),
    )
    routes.set(
      '/repos/org/repo/commits/oct6',
      jsonResponse({
        sha: 'oct6',
        parents: [{ sha: 'a' }, { sha: 'b' }, { sha: 'c' }],
      }),
    )
    const oct = await client.verifyMergedPullRequest({
      installationId: '1',
      owner: 'org',
      name: 'repo',
      prNumber: 6,
      candidateHeadSha: 'cand6',
      baseSha: 'base0',
    })
    assert.deepEqual(oct, {
      verified: false,
      strategy: 'unknown',
      reason: 'unexpected_parent_count',
    })
  })
})
