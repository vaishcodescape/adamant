import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createSecurityRoute } from '../../server/api/routes/security.ts'
import { type Db } from '../../server/db/client.ts'
import { type WebhookStore } from '../../server/api/services/webhookStore.ts'

interface FindingRow {
  id: string
  repositoryId: string
  packageName: string
  installedVersion: string
  advisoryId: string
  cveAliases: string[]
  severity: string
  fixedVersion: string | null
  summary: string
  status: string
  runId: string | null
  scannedSha: string
  firstSeenAt: Date
  lastSeenAt: Date
  createdAt: Date
  updatedAt: Date
}

describe('Security API routes: Step 3.5', () => {
  const repoRow = {
    id: 'repo-1',
    installationId: 'inst-1',
    owner: 'acme',
    name: 'eval',
    defaultBranch: 'main',
  }

  it('GET /repositories/:id/vulnerabilities returns findings sorted by severity', async () => {
    const now = new Date()
    const rows: FindingRow[] = [
      {
        id: 'f-1',
        repositoryId: 'repo-1',
        packageName: 'semver',
        installedVersion: '7.5.1',
        advisoryId: 'GHSA-low',
        cveAliases: [],
        severity: 'low',
        fixedVersion: '7.5.2',
        summary: 'Low severity issue',
        status: 'open',
        runId: null,
        scannedSha: 'sha-1',
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'f-2',
        repositoryId: 'repo-1',
        packageName: 'lodash',
        installedVersion: '4.17.20',
        advisoryId: 'GHSA-crit',
        cveAliases: ['CVE-2021-23337'],
        severity: 'critical',
        fixedVersion: '4.17.21',
        summary: 'Prototype pollution in lodash',
        status: 'open',
        runId: null,
        scannedSha: 'sha-1',
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]

    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => Promise.resolve(rows.slice().reverse()), // Simulating critical first
          }),
        }),
      }),
    } as unknown as Db

    const route = createSecurityRoute({ db: fakeDb })
    const res = await route.request('/repositories/repo-1/vulnerabilities')

    assert.equal(res.status, 200)
    const body = (await res.json()) as {
      findings: Array<{ packageName: string; severity: string; fixedVersion: string | null }>
    }
    assert.equal(body.findings.length, 2)
    assert.equal(body.findings[0]?.packageName, 'lodash')
    assert.equal(body.findings[0]?.severity, 'critical')
    assert.equal(body.findings[0]?.fixedVersion, '4.17.21')
    assert.equal(body.findings[1]?.packageName, 'semver')
    assert.equal(body.findings[1]?.severity, 'low')
  })

  it('POST /repositories/:id/vulnerabilities/:findingId/fix returns 404 for missing finding', async () => {
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([]),
          }),
        }),
      }),
    } as unknown as Db

    const fakeWebhookStore = {} as unknown as WebhookStore
    const route = createSecurityRoute({ db: fakeDb, webhookStore: fakeWebhookStore })
    const res = await route.request('/repositories/repo-1/vulnerabilities/f-missing/fix', {
      method: 'POST',
    })

    assert.equal(res.status, 404)
    const body = (await res.json()) as { error: string }
    assert.equal(body.error, 'Finding not found')
  })

  it('POST /repositories/:id/vulnerabilities/:findingId/fix rejects finding with no fix', async () => {
    const now = new Date()
    const finding: FindingRow = {
      id: 'f-nofix',
      repositoryId: 'repo-1',
      packageName: 'legacy-lib',
      installedVersion: '1.0.0',
      advisoryId: 'GHSA-nofix',
      cveAliases: [],
      severity: 'high',
      fixedVersion: null,
      summary: 'No fix available',
      status: 'open',
      runId: null,
      scannedSha: 'sha-1',
      firstSeenAt: now,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    }

    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([finding]),
          }),
        }),
      }),
    } as unknown as Db

    const fakeWebhookStore = {} as unknown as WebhookStore
    const route = createSecurityRoute({ db: fakeDb, webhookStore: fakeWebhookStore })
    const res = await route.request('/repositories/repo-1/vulnerabilities/f-nofix/fix', {
      method: 'POST',
    })

    assert.equal(res.status, 400)
    const body = (await res.json()) as { error: string }
    assert.ok(body.error.includes('No fixed version available'))
  })

  it('POST /repositories/:id/vulnerabilities/:findingId/fix queues a run and marks finding fixing', async () => {
    const now = new Date()
    const finding: FindingRow = {
      id: 'f-1',
      repositoryId: 'repo-1',
      packageName: 'lodash',
      installedVersion: '4.17.20',
      advisoryId: 'GHSA-p6mc-m468-83gw',
      cveAliases: ['CVE-2021-23337'],
      severity: 'high',
      fixedVersion: '4.17.21',
      summary: 'Prototype pollution',
      status: 'open',
      runId: null,
      scannedSha: '1111111111111111111111111111111111111111',
      firstSeenAt: now,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    }

    let updatedFinding: Record<string, unknown> | null = null
    let selectCallCount = 0
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => {
              selectCallCount++
              if (selectCallCount === 1) return Promise.resolve([finding])
              return Promise.resolve([repoRow])
            },
            then: (resolve: (val: unknown) => void) => resolve([{ total: 0 }]),
            [Symbol.iterator]: () => [{ total: 0 }][Symbol.iterator](),
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => ({
          where: () => {
            updatedFinding = vals
            return Promise.resolve()
          },
        }),
      }),
    } as unknown as Db

    const queuedPayloads: Array<Parameters<WebhookStore['createQueuedRun']>[0]> = []
    const fakeWebhookStore: WebhookStore = {
      createQueuedRun: async (input) => {
        queuedPayloads.push(input)
        return input.runId
      },
      transaction: async (cb) => cb(fakeWebhookStore),
      recordDelivery: async () => true,
      markDeliveryProcessed: async () => {},
      upsertInstallation: async () => 'inst-1',
      upsertRepository: async () => 'repo-1',
      findRunByPullRequest: async () => null,
      findAwaitingDeployRun: async () => null,
      markRunSucceeded: async () => {},
      recordAudit: async () => {},
    }

    const route = createSecurityRoute({ db: fakeDb, webhookStore: fakeWebhookStore })
    const res = await route.request('/repositories/repo-1/vulnerabilities/f-1/fix', {
      method: 'POST',
    })

    assert.equal(res.status, 201)
    const body = (await res.json()) as { runId: string; status: string }
    assert.equal(body.status, 'queued')
    assert.ok(body.runId)
    assert.equal(queuedPayloads.length, 1)
    assert.equal(queuedPayloads[0]?.vulnerabilityRepair?.packageName, 'lodash')
    assert.equal(queuedPayloads[0]?.vulnerabilityRepair?.fixedVersion, '4.17.21')
    assert.ok(updatedFinding)
    const findingRecord = updatedFinding as Record<string, unknown>
    assert.equal(findingRecord.status, 'fixing')
    assert.equal(findingRecord.runId, body.runId)
  })
})
