import { randomUUID } from 'node:crypto'
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  type VulnerabilityRepair,
  type SecurityFinding as ContractSecurityFinding,
} from '@adamant/contract'
import {
  repositories,
  repositoryHealSettings,
  runs,
  securityFindings,
  type Db,
} from '../../db/client.ts'
import { type AuthVariables } from '../middleware/auth.ts'
import { accessibleRepositories } from '../services/repositoryAccess.ts'
import { type WebhookStore } from '../services/webhookStore.ts'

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
}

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

  route.get('/repositories/:id/vulnerabilities', async (c) => {
    if (!db || !findRepository) {
      return c.json({ findings: [] })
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
      status: r.status as 'open' | 'fixing' | 'fixed' | 'ignored',
      runId: r.runId ?? null,
      scannedSha: r.scannedSha,
      firstSeenAt: r.firstSeenAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }))

    return c.json({ findings })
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

    if (!finding.fixedVersion) {
      return c.json({ error: 'No fixed version available for this vulnerability' }, 400)
    }

    if (finding.status === 'fixed' || finding.status === 'ignored') {
      return c.json({ error: `Cannot fix finding with status ${finding.status}` }, 400)
    }

    if (finding.status === 'fixing' && finding.runId) {
      return c.json({ runId: finding.runId, status: 'queued' }, 200)
    }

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

    const vulnerabilityRepair: VulnerabilityRepair = {
      findingId: finding.id,
      packageName: finding.packageName,
      installedVersion: finding.installedVersion,
      fixedVersion: finding.fixedVersion,
      advisoryId: finding.advisoryId,
      cveAliases: finding.cveAliases ?? [],
      severity: finding.severity as 'critical' | 'high' | 'moderate' | 'low',
      targetBranch: repo.defaultBranch,
      targetSha: finding.scannedSha,
    }
    const idempotencyKey = `security:${finding.id}:${finding.scannedSha}`

    const queued = await deps.webhookStore.createQueuedRun({
      runId: randomUUID(),
      repositoryId,
      sourceSha: finding.scannedSha,
      idempotencyKey,
      vulnerabilityRepair,
    })

    const markFixing = (runId: string) =>
      db
        .update(securityFindings)
        .set({ status: 'fixing', runId, updatedAt: new Date() })
        .where(eq(securityFindings.id, finding.id))

    if (queued) {
      await markFixing(queued)
      return c.json({ runId: queued, status: 'queued' }, 201)
    }

    // The store refuses a run without saying why. Each reason is the repository's state, not a
    // server fault, so it is answered as such instead of a 500 the app can only call "try again".
    const [existing] = await db
      .select({ id: runs.id, status: runs.status })
      .from(runs)
      .where(and(eq(runs.repositoryId, repositoryId), eq(runs.idempotencyKey, idempotencyKey)))
      .limit(1)
    if (existing) {
      // This finding at this commit already has its heal (a second click, say): hand that one back.
      await markFixing(existing.id)
      return c.json({ runId: existing.id, status: existing.status }, 200)
    }

    const [policy] = await db
      .select({ automatic: repositoryHealSettings.automatic })
      .from(repositoryHealSettings)
      .where(eq(repositoryHealSettings.repositoryId, repositoryId))
      .limit(1)
    if (policy && !policy.automatic) {
      return c.json(
        { error: 'Healing is turned off for this repository. Turn it on to fix vulnerabilities.' },
        409,
      )
    }

    return c.json({ error: 'This repository has used its heals for today. Try again later.' }, 429)
  })

  return route
}
