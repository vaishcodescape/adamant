import { randomUUID } from 'node:crypto'
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm'
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import {
  VulnerabilityRepairSchema,
  type CodeVulnerabilityRepair,
  type VulnerabilityRepair,
  type SecurityFinding as ContractSecurityFinding,
} from '@adamant/contract'
import {
  repositories,
  repositorySecurityScans,
  runs,
  securityFindings,
  type Db,
} from '../../db/client.ts'
import { type AuthVariables } from '../middleware/auth.ts'
import { createRateLimit } from '../middleware/rateLimit.ts'
import { explainQueueRefusal } from '../services/queueRefusal.ts'
import { accessibleRepositories } from '../services/repositoryAccess.ts'
import { codeFindingLine } from '../services/run-job-payload.ts'
import { type WebhookStore } from '../services/webhookStore.ts'
import { requestRepositoryScan } from '../../security/enqueue.ts'
import { canonicalPackageVersion, compareSemver } from '../../security/osv.ts'
import { reopenFindingsForDeadRun } from '../../security/scan.ts'
import { scanIsFresh } from '../../security/scan-status.ts'

export interface SecurityRepository {
  readonly id: string
  readonly defaultBranch: string
}

export interface SecurityRouteDependencies {
  readonly db?: Db
  readonly webhookStore?: WebhookStore
  /**
   * The repository when this user may see it, else null. Defaults to the same scope every other
   * repository route uses: installations owned or installed by the user's GitHub identity.
   */
  readonly findRepository?: (
    userId: string,
    repositoryId: string,
  ) => Promise<SecurityRepository | null>
  /** Asks the worker to scan one repository now. Defaults to a graphile job; tests inject one. */
  readonly requestScan?: (repositoryId: string) => Promise<void>
  readonly limitScans?: MiddlewareHandler
}

/** A scan is requested for a repository at most this often by reads alone. */
const SCAN_REQUEST_COOLDOWN_MS = 10 * 60 * 1000
/** A repository whose newest finding is older than this is due for a fresh scan. */
const SCAN_STALE_MS = 24 * 60 * 60 * 1000
/** The list is a screenful of rows, not an export: bound the read. */
const FINDINGS_LIMIT = 500
const SCAN_REQUEST_MAP_MAX = 10_000
const SCAN_TRIGGER_BURST = 6
const SCAN_TRIGGERS_PER_MINUTE = 2

/**
 * A heal for a finding that ended without merging (failed, or aborted) no longer holds the
 * finding: it goes back to open so the user can try again.
 */
const DEAD_RUN_STATUSES = ['failed', 'aborted']

// Both ids are uuid columns: anything else cannot name a row, and asking Postgres would be a 500.
const uuid = z.uuid()

const REPOSITORY_NOT_FOUND = 'Repository not found'
const FINDING_NOT_FOUND = 'Finding not found'

function accessibleRepository(db: Db) {
  return async (userId: string, repositoryId: string): Promise<SecurityRepository | null> => {
    const [row] = await db
      .select({ id: repositories.id, defaultBranch: repositories.defaultBranch })
      .from(repositories)
      .where(
        and(
          eq(repositories.id, repositoryId),
          inArray(repositories.id, accessibleRepositories(db, userId)),
        ),
      )
      .limit(1)
    return row ?? null
  }
}

export function createSecurityRoute(deps: SecurityRouteDependencies) {
  const route = new Hono<{ Variables: AuthVariables }>()
  const db = deps.db
  const findRepository = deps.findRepository ?? (db ? accessibleRepository(db) : null)

  const requestScan =
    deps.requestScan ?? (db ? (id: string) => requestRepositoryScan(db, id) : async () => {})
  const limitScans =
    deps.limitScans ??
    createRateLimit({
      burst: SCAN_TRIGGER_BURST,
      perMinute: SCAN_TRIGGERS_PER_MINUTE,
      clientKey: (c) => `scan:${String(c.get('userId'))}:${c.req.param('id')}`,
      message: 'Too many vulnerability scans requested. Try again shortly.',
    })
  const lastScanRequest = new Map<string, number>()
  const requestScanThrottled = (repositoryId: string) => {
    const now = Date.now()
    if (now - (lastScanRequest.get(repositoryId) ?? 0) < SCAN_REQUEST_COOLDOWN_MS) return
    lastScanRequest.delete(repositoryId)
    lastScanRequest.set(repositoryId, now)
    for (const oldest of lastScanRequest.keys()) {
      if (lastScanRequest.size <= SCAN_REQUEST_MAP_MAX) break
      lastScanRequest.delete(oldest)
    }
    void requestScan(repositoryId).catch(() => {
      // A failed request must not fail the read; the next one after the cooldown retries.
      lastScanRequest.delete(repositoryId)
    })
  }

  route.get('/repositories/:id/vulnerabilities', async (c) => {
    if (!db || !findRepository) {
      return c.json({ findings: [], scan: null })
    }

    const repositoryId = c.req.param('id')
    if (!uuid.safeParse(repositoryId).success) {
      return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    }
    if (!(await findRepository(c.get('userId'), repositoryId))) {
      return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    }

    const rows = await db
      .select()
      .from(securityFindings)
      .where(eq(securityFindings.repositoryId, repositoryId))
      .orderBy(
        sql`case ${securityFindings.severity}
          when 'critical' then 1
          when 'high' then 2
          when 'moderate' then 3
          when 'low' then 4
          else 5
        end`,
        asc(securityFindings.packageName),
      )
      .limit(FINDINGS_LIMIT)

    const fixingRunIds = [
      ...new Set(rows.flatMap((row) => (row.status === 'fixing' && row.runId ? [row.runId] : []))),
    ]
    if (fixingRunIds.length > 0) {
      const dead = await db
        .select({ id: runs.id })
        .from(runs)
        .where(and(inArray(runs.id, fixingRunIds), inArray(runs.status, DEAD_RUN_STATUSES)))
      const deadIds = new Set(dead.map((run) => run.id))
      for (const runId of deadIds) await reopenFindingsForDeadRun(db, runId)
      for (const row of rows) {
        if (row.runId && deadIds.has(row.runId) && row.status === 'fixing') {
          row.status = row.reproduced ? 'reproduced' : 'open'
          row.runId = null
        }
      }
    }

    const scanRows = await db
      .select()
      .from(repositorySecurityScans)
      .where(eq(repositorySecurityScans.repositoryId, repositoryId))
      .limit(1)
    const scanRow = scanRows[0]
    // A read never waits on the job. A missing or stale row asks for one and says it is queued.
    // The panel polls only while the status is queued or running, so a stale "complete" would
    // hide the rescan and its findings.
    const fresh = scanIsFresh(scanRow, Date.now(), SCAN_STALE_MS)
    if (!fresh) requestScanThrottled(repositoryId)
    const rescanning =
      scanRow !== undefined &&
      (scanRow.status === 'complete' || scanRow.status === 'incomplete') &&
      !fresh
    const scan =
      scanRow === undefined || rescanning
        ? {
            status: 'queued' as const,
            scannedSha: scanRow?.scannedSha ?? null,
            finishedAt: null,
            error: null,
          }
        : {
            status: scanRow.status,
            scannedSha: scanRow.scannedSha,
            finishedAt: scanRow.finishedAt?.toISOString() ?? null,
            error: scanRow.error,
          }

    const findings: ContractSecurityFinding[] = rows.map((r) => ({
      id: r.id,
      repositoryId: r.repositoryId,
      packageName: r.packageName,
      installedVersion: r.installedVersion,
      advisoryId: r.advisoryId,
      cveAliases: r.cveAliases ?? [],
      severity: r.severity as 'critical' | 'high' | 'moderate' | 'low',
      fixedVersion: r.fixedVersion ?? null,
      summary: r.summary ?? '',
      status: r.status as ContractSecurityFinding['status'],
      runId: r.runId ?? null,
      scannedSha: r.scannedSha,
      firstSeenAt: r.firstSeenAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      ...(r.cweId
        ? {
            cweId: r.cweId,
            reproduced: r.reproduced,
            oracleStatus: (r.oracleStatus ?? null) as ContractSecurityFinding['oracleStatus'],
          }
        : {}),
    }))

    return c.json({ findings, scan })
  })

  route.post('/repositories/:id/vulnerabilities/scan', limitScans, async (c) => {
    if (!db || !findRepository) {
      return c.json({ error: 'Database required for vulnerability scans' }, 503)
    }
    const repositoryId = c.req.param('id')
    if (!uuid.safeParse(repositoryId).success) {
      return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    }
    if (!(await findRepository(c.get('userId'), repositoryId))) {
      return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    }
    await requestScan(repositoryId)
    return c.json({ status: 'queued' }, 202)
  })

  route.post('/repositories/:id/vulnerabilities/:findingId/fix', async (c) => {
    if (!db || !deps.webhookStore || !findRepository) {
      return c.json({ error: 'Database required for vulnerability fixes' }, 503)
    }

    const repositoryId = c.req.param('id')
    const findingId = c.req.param('findingId')
    if (!uuid.safeParse(repositoryId).success) {
      return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    }
    if (!uuid.safeParse(findingId).success) {
      return c.json({ error: FINDING_NOT_FOUND }, 404)
    }

    // Before the finding, so another user's repository answers the same as one that does not exist.
    const repo = await findRepository(c.get('userId'), repositoryId)
    if (!repo) {
      return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    }

    const [finding] = await db
      .select()
      .from(securityFindings)
      .where(
        and(eq(securityFindings.id, findingId), eq(securityFindings.repositoryId, repositoryId)),
      )
      .limit(1)

    if (!finding) {
      return c.json({ error: FINDING_NOT_FOUND }, 404)
    }

    const isCodeFinding = Boolean(finding.cweId)
    if (!isCodeFinding && !finding.fixedVersion) {
      return c.json({ error: 'No fixed version available for this vulnerability' }, 400)
    }

    if (finding.status === 'fixed' || finding.status === 'ignored') {
      return c.json({ error: `Cannot fix finding with status ${finding.status}` }, 400)
    }

    let staleRunId: string | null = null
    if (finding.status === 'fixing' && finding.runId) {
      const [current] = await db
        .select({ status: runs.status })
        .from(runs)
        .where(eq(runs.id, finding.runId))
        .limit(1)
      if (current && !DEAD_RUN_STATUSES.includes(current.status)) {
        return c.json({ runId: finding.runId, status: 'queued' }, 200)
      }
      // The heal ended without a merge; without this the finding stays "fixing" for good.
      staleRunId = finding.runId
    }

    // One heal per package and commit. Each Fix click started its own: two heals raced to
    // upgrade the same package on the same commit, each to its own advisory's version, and
    // opened competing pull requests. The package's highest fixed version clears every open
    // advisory against it, and a click on a sibling joins the heal already under way.
    const siblings = isCodeFinding
      ? []
      : await db
          .select({
            id: securityFindings.id,
            status: securityFindings.status,
            runId: securityFindings.runId,
            fixedVersion: securityFindings.fixedVersion,
          })
          .from(securityFindings)
          .where(
            and(
              eq(securityFindings.repositoryId, repositoryId),
              eq(securityFindings.packageName, finding.packageName),
              eq(securityFindings.scannedSha, finding.scannedSha),
              sql`${securityFindings.cweId} is null`,
              sql`${securityFindings.status} not in ('fixed', 'ignored')`,
            ),
          )
    const siblingRunIds = [
      ...new Set(
        siblings.flatMap((s) =>
          s.id !== finding.id && s.status === 'fixing' && s.runId ? [s.runId] : [],
        ),
      ),
    ]
    if (siblingRunIds.length > 0) {
      const underWay = await db
        .select({ id: runs.id, status: runs.status })
        .from(runs)
        .where(inArray(runs.id, siblingRunIds))
      const live = underWay.find((run) => !DEAD_RUN_STATUSES.includes(run.status))
      if (live) {
        await db
          .update(securityFindings)
          .set({ status: 'fixing', runId: live.id, updatedAt: new Date() })
          .where(eq(securityFindings.id, finding.id))
        return c.json({ runId: live.id, status: 'queued' }, 200)
      }
    }
    const targetVersion = siblings.reduce<string | null>(
      (highest, s) =>
        s.fixedVersion && (highest === null || compareSemver(s.fixedVersion, highest) > 0)
          ? s.fixedVersion
          : highest,
      finding.fixedVersion,
    )
    const covered = siblings.flatMap((s) =>
      s.fixedVersion && targetVersion && compareSemver(s.fixedVersion, targetVersion) <= 0
        ? [s.id]
        : [],
    )

    // Limit: at most 3 open security PRs/runs per repo
    const [openRuns] = await db
      .select({ total: count() })
      .from(runs)
      .where(
        and(
          eq(runs.repositoryId, repositoryId),
          eq(runs.kind, 'security'),
          sql`${runs.status} in ('queued', 'running', 'awaiting_hitl')`,
        ),
      )

    if ((openRuns?.total ?? 0) >= 3) {
      return c.json({ error: 'Too many open security heals (maximum 3 allowed)' }, 429)
    }

    // A retry after a dead heal needs its own key: the first run still owns the original one.
    const keyBase = `${isCodeFinding ? 'code-security' : 'security'}:${finding.id}:${finding.scannedSha}`
    const idempotencyKey = staleRunId ? `${keyBase}:retry:${randomUUID()}` : keyBase

    let vulnerabilityRepair: VulnerabilityRepair | undefined
    let codeVulnerabilityRepair: CodeVulnerabilityRepair | undefined
    if (finding.cweId) {
      const affectedLine = codeFindingLine(finding.advisoryId, finding.cweId)
      codeVulnerabilityRepair = {
        findingId: finding.id,
        cweId: finding.cweId,
        advisoryId: finding.advisoryId,
        affectedFile: finding.packageName,
        ...(affectedLine !== undefined ? { affectedLine } : {}),
        severity: finding.severity as 'critical' | 'high' | 'moderate' | 'low',
        targetBranch: repo.defaultBranch,
        targetSha: finding.scannedSha,
      }
    } else {
      const installedVersion = canonicalPackageVersion(finding.installedVersion)
      const fixedVersion = canonicalPackageVersion(targetVersion ?? '')
      const parsed =
        installedVersion !== null && fixedVersion !== null
          ? VulnerabilityRepairSchema.safeParse({
              findingId: finding.id,
              packageName: finding.packageName,
              installedVersion,
              fixedVersion,
              advisoryId: finding.advisoryId,
              cveAliases: finding.cveAliases ?? [],
              severity: finding.severity,
              targetBranch: repo.defaultBranch,
              targetSha: finding.scannedSha,
            })
          : null
      if (!parsed?.success) {
        return c.json({ error: 'No fixed version available for this vulnerability' }, 400)
      }
      vulnerabilityRepair = parsed.data
    }

    const webhookStore = deps.webhookStore
    const queue = (key: string) =>
      webhookStore.createQueuedRun({
        runId: randomUUID(),
        repositoryId,
        sourceSha: finding.scannedSha,
        idempotencyKey: key,
        ...(vulnerabilityRepair ? { vulnerabilityRepair } : {}),
        ...(codeVulnerabilityRepair ? { codeVulnerabilityRepair } : {}),
      })
    let queued = await queue(idempotencyKey)
    let refusal = queued ? null : await explainQueueRefusal(db, repositoryId, idempotencyKey)
    // The finding's last heal failed and gave the finding back, but that run still owns the key:
    // Fix handed back the failed heal, so a finding could never be fixed again at that commit.
    if (refusal?.kind === 'existing' && DEAD_RUN_STATUSES.includes(refusal.status)) {
      const retryKey = `${keyBase}:retry:${randomUUID()}`
      queued = await queue(retryKey)
      refusal = queued ? null : await explainQueueRefusal(db, repositoryId, retryKey)
    }

    const markFixing = (runId: string) =>
      db
        .update(securityFindings)
        .set({ status: 'fixing', runId, updatedAt: new Date() })
        // Every advisory the upgrade clears, so their Fix buttons show the same heal.
        .where(inArray(securityFindings.id, [...new Set([finding.id, ...covered])]))

    if (queued) {
      await markFixing(queued)
      await deps.webhookStore.recordAudit?.(queued, 'run.queued', {
        via: codeVulnerabilityRepair ? 'code-security' : 'security',
        ...(vulnerabilityRepair ? { vulnerabilityRepair } : {}),
        ...(codeVulnerabilityRepair ? { codeVulnerabilityRepair } : {}),
      })
      return c.json({ runId: queued, status: 'queued' }, 201)
    }

    if (!refusal) throw new Error('A refused heal has no reason')
    if (refusal.kind === 'existing') {
      // This finding at this commit already has its heal (a second click, say): hand that one back.
      await markFixing(refusal.runId)
      return c.json({ runId: refusal.runId, status: refusal.status }, 200)
    }
    if (refusal.kind === 'healing_off') {
      return c.json(
        { error: 'Healing is turned off for this repository. Turn it on to fix vulnerabilities.' },
        409,
      )
    }
    return c.json({ error: 'This repository has used its heals for today. Try again later.' }, 429)
  })

  return route
}
