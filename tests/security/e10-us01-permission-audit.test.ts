import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  GITHUB_APP_LEAST_PRIVILEGE_PERMISSIONS,
  GITHUB_APP_PERMISSION_JUSTIFICATIONS,
  auditInstallationPermissions,
} from '../../server/worker/doctor.ts'
import { GitHubApiError, createGitHubClient, type FetchLike } from '../../server/worker/github.ts'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

describe('E10 US-01 — GitHub App permission audit & least-privilege scoping', () => {
  it('accepts the minimal justified GitHub App permission profile and documents every permission', () => {
    for (const permission of Object.keys(GITHUB_APP_LEAST_PRIVILEGE_PERMISSIONS)) {
      assert.ok(
        (GITHUB_APP_PERMISSION_JUSTIFICATIONS[permission] ?? '').length > 10,
        `Missing justification for ${permission}`,
      )
    }

    const audit = auditInstallationPermissions(GITHUB_APP_LEAST_PRIVILEGE_PERMISSIONS)
    assert.deepEqual(audit, {
      compliant: true,
      missing: [],
      excessive: [],
    })
  })

  it('flags missing required permissions and over-privileged admin/workflow/write grants', () => {
    const missingAudit = auditInstallationPermissions({
      contents: 'read',
      pull_requests: 'write',
      metadata: 'read',
    })
    assert.equal(missingAudit.compliant, false)
    assert.deepEqual(missingAudit.missing, ['contents:write', 'actions:read'])

    const excessiveAudit = auditInstallationPermissions({
      ...GITHUB_APP_LEAST_PRIVILEGE_PERMISSIONS,
      actions: 'write',
      administration: 'write',
      workflows: 'write',
      secrets: 'read',
      organization_secrets: 'write',
    })
    assert.equal(excessiveAudit.compliant, false)
    assert.deepEqual(excessiveAudit.excessive, [
      'actions:write (expected <= read)',
      'administration:write',
      'workflows:write',
      'secrets:read',
      'organization_secrets:write',
    ])
  })

  it('mints least-privilege repository/permission-scoped installation tokens and fails closed on excess scopes', async () => {
    const requests: { url: string; body?: string }[] = []
    const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString()
    const fetchImpl: FetchLike = async (url, init) => {
      requests.push({
        url,
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      })
      return Response.json({ token: `ghs_scoped_${requests.length}`, expires_at: expiresAt })
    }

    const client = createGitHubClient(
      { appId: '42', privateKey, apiBaseUrl: 'https://api.github.test' },
      fetchImpl,
    )

    const tokenA = await client.installationToken('99', {
      repositories: ['repo-a'],
      permissions: { contents: 'read', actions: 'read' },
    })
    const tokenAReused = await client.installationToken('99', {
      repositories: ['repo-a'],
      permissions: { actions: 'read', contents: 'read' },
    })
    const tokenB = await client.installationToken('99', {
      repositories: ['repo-b'],
      permissions: { contents: 'write', pull_requests: 'write' },
    })

    assert.equal(tokenA, 'ghs_scoped_1')
    assert.equal(tokenAReused, 'ghs_scoped_1')
    assert.equal(tokenB, 'ghs_scoped_2')
    assert.equal(requests.length, 2)
    assert.deepEqual(JSON.parse(requests[0]?.body ?? '{}'), {
      repositories: ['repo-a'],
      permissions: { actions: 'read', contents: 'read' },
    })

    await assert.rejects(
      () =>
        client.installationToken('99', {
          repositories: ['repo-a'],
          permissions: { administration: 'write' },
        }),
      (err: unknown) => err instanceof GitHubApiError && err.status === 403,
    )
    await assert.rejects(
      () =>
        client.installationToken('99', {
          repositories: ['repo-a'],
          permissions: { actions: 'write' },
        }),
      (err: unknown) => err instanceof GitHubApiError && err.status === 403,
    )
    await assert.rejects(
      () =>
        client.installationToken('99', {
          repositories: ['../escape'],
        }),
      (err: unknown) => err instanceof GitHubApiError && err.status === 400,
    )
    assert.equal(requests.length, 2, 'Denied scope requests must never hit GitHub API')
  })
})
