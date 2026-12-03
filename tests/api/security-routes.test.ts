import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { VulnerabilityRepairSchema } from '@adamant/contract'
import { createSecurityRoute, type SecurityRepository } from '../../server/api/routes/security.ts'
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
  cweId?: string | null
  reproduced?: boolean
  oracleStatus?: string | null
}

const REPO_ID = '00000000-0000-4000-8000-000000000001'
const OTHER_REPO_ID = '00000000-0000-4000-8000-000000000002'
const FINDING_ID = '00000000-0000-4000-8000-0000000000f1'
const EXISTING_RUN_ID = '00000000-0000-4000-8000-0000000000a1'
const SHA = '1111111111111111111111111111111111111111'

const repoRow: SecurityRepository = { id: REPO_ID, defaultBranch: 'main' }

/** Only REPO_ID is this user's; any other repository is someone else's or does not exist. */
const findRepository = async (_userId: string, repositoryId: string) =>
  repositoryId === REPO_ID ? repoRow : null

function findingRow(overrides: Partial<FindingRow> = {}): FindingRow {
  const now = new Date()
  return {
    id: FINDING_ID,
    repositoryId: REPO_ID,
    packageName: 'lodash',
    installedVersion: '4.17.20',
    advisoryId: 'GHSA-p6mc-m468-83gw',
    cveAliases: ['CVE-2021-23337'],
    severity: 'high',
    fixedVersion: '4.17.21',
    summary: 'Prototype pollution',
    status: 'open',
    runId: null,
    scannedSha: SHA,
    firstSeenAt: now,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

/**
 * A Drizzle stand-in: each select, in the order the route runs them, answers with the next
 * prepared rows, and each update's values are recorded. A query nobody prepared fails the test.
 */
function fakeDb(selects: unknown[][]) {
  const updates: Record<string, unknown>[] = []
  const next = () => {
    const rows = selects.shift()
    if (!rows) throw new Error('unexpected query')
    return Promise.resolve(rows)
  }
  const query = {
    from: () => query,
    where: () => query,
    orderBy: () => query,
    limit: next,
    then: (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
      next().then(resolve, reject),
  }
  const db = {
    select: () => query,
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          updates.push(values)
          return Promise.resolve()
        },
      }),
    }),
  } as unknown as Db
  return { db, updates, remaining: selects }
}

function fakeWebhookStore(queue: (runId: string) => string | null) {
  const queued: Array<Parameters<WebhookStore['createQueuedRun']>[0]> = []
  const store: WebhookStore = {
    createQueuedRun: async (input) => {
      queued.push(input)
      return queue(input.runId)
    },
    transaction: async (cb) => cb(store),
    recordDelivery: async () => true,
    markDeliveryProcessed: async () => {},
    upsertInstallation: async () => 'inst-1',
    upsertRepository: async () => REPO_ID,
    findRunByPullRequest: async () => null,
    findAwaitingDeployRun: async () => null,
    rememberWorkflowCompletion: async () => {},
    workflowCompletion: async () => null,
    workflowPathFor: async () => null,
    markRunSucceeded: async () => false,
    recordAudit: async () => {},
  }
  return { store, queued }
}

const fixPath = (repositoryId = REPO_ID, findingId = FINDING_ID) =>
  `/repositories/${repositoryId}/vulnerabilities/${findingId}/fix`

describe('Security API routes: Step 3.5', () => {
  it('GET /repositories/:id/vulnerabilities returns findings sorted by severity', async () => {
    const rows = [
      findingRow({ id: 'f-2', packageName: 'lodash', severity: 'critical' }),
      findingRow({
        id: 'f-1',
        packageName: 'semver',
        installedVersion: '7.5.1',
        fixedVersion: '7.5.2',
        severity: 'low',
      }),
    ]
    const { db } = fakeDb([
      rows,
      [{ status: 'complete', scannedSha: SHA, error: null, finishedAt: new Date() }],
    ])

    const route = createSecurityRoute({ db, findRepository })
    const res = await route.request(`/repositories/${REPO_ID}/vulnerabilities`)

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

  it('GET answers 404, not 500, for a repository id that is not a uuid', async () => {
    const { db, remaining } = fakeDb([])
    const route = createSecurityRoute({ db, findRepository })

    const res = await route.request('/repositories/acme%2Feval/vulnerabilities')

    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { error: 'Repository not found' })
    assert.equal(remaining.length, 0)
  })

  it("GET does not show another user's repository findings", async () => {
    const { db } = fakeDb([[findingRow({ repositoryId: OTHER_REPO_ID })]])
    const route = createSecurityRoute({ db, findRepository })

    const res = await route.request(`/repositories/${OTHER_REPO_ID}/vulnerabilities`)

    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { error: 'Repository not found' })
  })

  it('POST /repositories/:id/vulnerabilities/:findingId/fix returns 404 for missing finding', async () => {
    const { db } = fakeDb([[]])
    const { store } = fakeWebhookStore(() => null)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 404)
    const body = (await res.json()) as { error: string }
    assert.equal(body.error, 'Finding not found')
  })

  it('POST answers 404, not 500, for a finding id that is not a uuid', async () => {
    const { db, remaining } = fakeDb([])
    const { store, queued } = fakeWebhookStore(() => null)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(REPO_ID, 'f-1'), { method: 'POST' })

    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { error: 'Finding not found' })
    assert.equal(remaining.length, 0)
    assert.equal(queued.length, 0)
  })

  it("POST does not start a heal on another user's repository", async () => {
    const { db } = fakeDb([[findingRow({ repositoryId: OTHER_REPO_ID })], [{ total: 0 }]])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(OTHER_REPO_ID), { method: 'POST' })

    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { error: 'Repository not found' })
    assert.equal(queued.length, 0)
  })

  it('POST /repositories/:id/vulnerabilities/:findingId/fix rejects finding with no fix', async () => {
    const { db } = fakeDb([[findingRow({ fixedVersion: null })]])
    const { store } = fakeWebhookStore(() => null)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 400)
    const body = (await res.json()) as { error: string }
    assert.ok(body.error.includes('No fixed version available'))
  })

  it('POST queues a heal when the stored fix is a prefixed semver', async () => {
    const { db } = fakeDb([
      [findingRow({ installedVersion: 'v4.17.20', fixedVersion: 'v4.17.21' })],
      [findingRow({ installedVersion: 'v4.17.20', fixedVersion: 'v4.17.21' })],
      [{ total: 0 }],
    ])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 201)
    const repair = queued[0]?.vulnerabilityRepair
    assert.equal(VulnerabilityRepairSchema.safeParse(repair).success, true)
    assert.equal(repair?.installedVersion, '4.17.20')
    assert.equal(repair?.fixedVersion, '4.17.21')
  })

  it('POST /repositories/:id/vulnerabilities/:findingId/fix queues a run and marks finding fixing', async () => {
    const { db, updates } = fakeDb([[findingRow()], [findingRow()], [{ total: 0 }]])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 201)
    const body = (await res.json()) as { runId: string; status: string }
    assert.equal(body.status, 'queued')
    assert.ok(body.runId)
    assert.equal(queued.length, 1)
    assert.equal(queued[0]?.idempotencyKey, `security:${FINDING_ID}:${SHA}`)
    assert.equal(queued[0]?.vulnerabilityRepair?.packageName, 'lodash')
    assert.equal(queued[0]?.vulnerabilityRepair?.fixedVersion, '4.17.21')
    assert.equal(VulnerabilityRepairSchema.safeParse(queued[0]?.vulnerabilityRepair).success, true)
    assert.equal(queued[0]?.vulnerabilityRepair?.targetBranch, 'main')
    assert.equal(updates.length, 1)
    assert.equal(updates[0]?.status, 'fixing')
    assert.equal(updates[0]?.runId, body.runId)
  })

  it('POST hands back the heal this finding already has instead of a 500', async () => {
    const { db, updates } = fakeDb([
      [findingRow()],
      [findingRow()],
      [{ total: 1 }],
      [{ id: EXISTING_RUN_ID, status: 'running' }],
    ])
    const { store } = fakeWebhookStore(() => null)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { runId: EXISTING_RUN_ID, status: 'running' })
    assert.equal(updates[0]?.status, 'fixing')
    assert.equal(updates[0]?.runId, EXISTING_RUN_ID)
  })

  it('POST says healing is off instead of a 500 when the repository has it turned off', async () => {
    const { db, updates } = fakeDb([
      [findingRow()],
      [findingRow()],
      [{ total: 0 }],
      [],
      [{ automatic: false }],
    ])
    const { store } = fakeWebhookStore(() => null)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 409)
    const body = (await res.json()) as { error: string }
    assert.match(body.error, /Healing is turned off/)
    assert.equal(updates.length, 0)
  })

  it('POST says the daily limit is used up instead of a 500', async () => {
    const { db, updates } = fakeDb([
      [findingRow()],
      [findingRow()],
      [{ total: 0 }],
      [],
      [{ automatic: true }],
    ])
    const { store } = fakeWebhookStore(() => null)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 429)
    const body = (await res.json()) as { error: string }
    assert.match(body.error, /used its heals for today/)
    assert.equal(updates.length, 0)
  })

  it('GET carries the code-finding fields the contract defines', async () => {
    const { db } = fakeDb([
      [
        findingRow({
          packageName: 'src/download.ts',
          installedVersion: 'n/a',
          advisoryId: 'CWE-22:src/download.ts:12',
          fixedVersion: null,
          cweId: 'CWE-22',
          reproduced: true,
          oracleStatus: 'passed',
        }),
      ],
      [{ status: 'complete', scannedSha: SHA, error: null, finishedAt: new Date() }],
    ])
    const route = createSecurityRoute({ db, findRepository })
    const res = await route.request(`/repositories/${REPO_ID}/vulnerabilities`)
    const body = (await res.json()) as { findings: Array<Record<string, unknown>> }
    assert.equal(body.findings[0]?.cweId, 'CWE-22')
    assert.equal(body.findings[0]?.reproduced, true)
    assert.equal(body.findings[0]?.oracleStatus, 'passed')
  })

  it('GET says a stale scan is queued so the panel keeps polling', async () => {
    const asked: string[] = []
    const stale = new Date(Date.now() - 25 * 60 * 60 * 1000)
    const { db } = fakeDb([
      [findingRow()],
      [{ status: 'complete', scannedSha: SHA, error: null, finishedAt: stale }],
    ])
    const route = createSecurityRoute({
      db,
      findRepository,
      requestScan: async (id) => void asked.push(id),
    })

    const res = await route.request(`/repositories/${REPO_ID}/vulnerabilities`)

    assert.equal(res.status, 200)
    const body = (await res.json()) as {
      findings: unknown[]
      scan: { status: string; error: string | null }
    }
    assert.equal(body.findings.length, 1)
    assert.equal(body.scan.status, 'queued')
    assert.equal(body.scan.error, null)
    assert.deepEqual(asked, [REPO_ID])
  })

  it('GET leaves a fresh scan complete and does not ask again', async () => {
    const asked: string[] = []
    const { db } = fakeDb([
      [],
      [{ status: 'complete', scannedSha: SHA, error: null, finishedAt: new Date() }],
    ])
    const route = createSecurityRoute({
      db,
      findRepository,
      requestScan: async (id) => void asked.push(id),
    })

    const res = await route.request(`/repositories/${REPO_ID}/vulnerabilities`)
    const body = (await res.json()) as { scan: { status: string } }
    assert.equal(body.scan.status, 'complete')
    assert.deepEqual(asked, [])
  })

  it('GET asks for a scan when the repository has no findings yet, once per cooldown', async () => {
    const asked: string[] = []
    const { db } = fakeDb([[], [], [], []])
    const route = createSecurityRoute({
      db,
      findRepository,
      requestScan: async (id) => void asked.push(id),
    })
    await route.request(`/repositories/${REPO_ID}/vulnerabilities`)
    await route.request(`/repositories/${REPO_ID}/vulnerabilities`)
    assert.deepEqual(asked, [REPO_ID])
  })

  it('POST /vulnerabilities/scan queues a scan for a repository the user can see', async () => {
    const asked: string[] = []
    const { db } = fakeDb([])
    const route = createSecurityRoute({
      db,
      findRepository,
      requestScan: async (id) => void asked.push(id),
    })
    const res = await route.request(`/repositories/${REPO_ID}/vulnerabilities/scan`, {
      method: 'POST',
    })
    assert.equal(res.status, 202)
    assert.deepEqual(asked, [REPO_ID])
    const other = await route.request(`/repositories/${OTHER_REPO_ID}/vulnerabilities/scan`, {
      method: 'POST',
    })
    assert.equal(other.status, 404)
  })

  it('POST repairs a code finding (no fixed version) through a code repair run', async () => {
    const { db, updates } = fakeDb([
      [
        findingRow({
          packageName: 'src/download.ts',
          installedVersion: 'n/a',
          advisoryId: 'CWE-22:src/download.ts:12',
          fixedVersion: null,
          cweId: 'CWE-22',
        }),
      ],
      [{ total: 0 }],
    ])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })
    const res = await route.request(fixPath(), { method: 'POST' })
    assert.equal(res.status, 201)
    assert.equal(queued[0]?.idempotencyKey, `code-security:${FINDING_ID}:${SHA}`)
    assert.equal(queued[0]?.vulnerabilityRepair, undefined)
    assert.equal(queued[0]?.codeVulnerabilityRepair?.affectedFile, 'src/download.ts')
    assert.equal(queued[0]?.codeVulnerabilityRepair?.affectedLine, 12)
    assert.equal(updates[0]?.status, 'fixing')
  })

  it('POST lets the user retry a finding whose heal failed instead of replaying that run', async () => {
    const { db } = fakeDb([
      [findingRow({ status: 'fixing', runId: EXISTING_RUN_ID })],
      [{ status: 'failed' }],
      [findingRow({ status: 'fixing', runId: EXISTING_RUN_ID })],
      [{ total: 0 }],
    ])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })
    const res = await route.request(fixPath(), { method: 'POST' })
    assert.equal(res.status, 201)
    assert.ok(queued[0]?.idempotencyKey.startsWith(`security:${FINDING_ID}:${SHA}:retry:`))
  })

  it('POST still hands back a heal that is running', async () => {
    const { db } = fakeDb([
      [findingRow({ status: 'fixing', runId: EXISTING_RUN_ID })],
      [{ status: 'running' }],
    ])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })
    const res = await route.request(fixPath(), { method: 'POST' })
    assert.equal(res.status, 200)
    assert.equal(queued.length, 0)
  })

  it("POST upgrades to the package's highest fixed version, clearing its other advisories too", async () => {
    // Four lodash advisories at one commit, fixed in 4.17.21 and 4.18.0.
    const sibling = findingRow({
      id: '00000000-0000-4000-8000-0000000000f2',
      fixedVersion: '4.18.0',
    })
    const { db, updates } = fakeDb([[findingRow()], [findingRow(), sibling], [{ total: 0 }]])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 201)
    assert.equal(queued.length, 1)
    assert.equal(queued[0]?.vulnerabilityRepair?.fixedVersion, '4.18.0')
    assert.equal(updates[0]?.status, 'fixing')
  })

  it('POST joins the heal a sibling advisory of the package already has, instead of racing it', async () => {
    const sibling = findingRow({
      id: '00000000-0000-4000-8000-0000000000f2',
      fixedVersion: '4.18.0',
      status: 'fixing',
      runId: EXISTING_RUN_ID,
    })
    const { db, updates } = fakeDb([
      [findingRow()],
      [findingRow(), sibling],
      [{ id: EXISTING_RUN_ID, status: 'running' }],
    ])
    const { store, queued } = fakeWebhookStore((runId) => runId)
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { runId: EXISTING_RUN_ID, status: 'queued' })
    assert.equal(queued.length, 0, 'no second heal of the same package')
    assert.equal(updates[0]?.runId, EXISTING_RUN_ID)
  })

  it('POST starts a new heal for a finding whose failed heal gave it back, not the failed one', async () => {
    // The failed heal reopened the finding (open, no run), but still owns its idempotency key.
    const { db } = fakeDb([
      [findingRow()],
      [findingRow()],
      [{ total: 0 }],
      [{ id: EXISTING_RUN_ID, status: 'failed' }],
    ])
    let calls = 0
    const { store, queued } = fakeWebhookStore((runId) => (++calls === 1 ? null : runId))
    const route = createSecurityRoute({ db, webhookStore: store, findRepository })

    const res = await route.request(fixPath(), { method: 'POST' })

    assert.equal(res.status, 201)
    const body = (await res.json()) as { runId: string }
    assert.notEqual(body.runId, EXISTING_RUN_ID)
    assert.equal(queued.length, 2)
    assert.ok(queued[1]?.idempotencyKey.startsWith(`security:${FINDING_ID}:${SHA}:retry:`))
  })
})
