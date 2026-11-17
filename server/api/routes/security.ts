import { randomUUID } from 'node:crypto'
import { and, asc, count, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import {
  type VulnerabilityRepair,
  type SecurityFinding as ContractSecurityFinding,
} from '@adamant/contract'
import { repositories, runs, securityFindings, type Db } from '../../db/client.ts'
import { type AuthVariables } from '../middleware/auth.ts'
import { type WebhookStore } from '../services/webhookStore.ts'

export interface SecurityRouteDependencies {
  readonly db?: Db
  readonly webhookStore?: WebhookStore
}

export function createSecurityRoute(deps: SecurityRouteDependencies) {
  const route = new Hono<{ Variables: AuthVariables }>()

  route.get('/repositories/:id/vulnerabilities', async (c) => {
    const repositoryId = c.req.param('id')
    if (!repositoryId) {
      return c.json({ error: 'Invalid repository id' }, 400)
    }

    if (!deps.db) {
      return c.json({ findings: [] })
    }

    const rows = await deps.db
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
    const repositoryId = c.req.param('id')
    const findingId = c.req.param('findingId')

    if (!repositoryId || !findingId) {
      return c.json({ error: 'Invalid request parameters' }, 400)
    }

    if (!deps.db || !deps.webhookStore) {
      return c.json({ error: 'Database required for vulnerability fixes' }, 503)
    }

    const [finding] = await deps.db
      .select()
      .from(securityFindings)
      .where(
        and(eq(securityFindings.id, findingId), eq(securityFindings.repositoryId, repositoryId)),
      )
      .limit(1)

    if (!finding) {
      return c.json({ error: 'Finding not found' }, 404)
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

    const [repo] = await deps.db
      .select()
      .from(repositories)
      .where(eq(repositories.id, repositoryId))
      .limit(1)

    if (!repo) {
      return c.json({ error: 'Repository not found' }, 404)
    }

    // Limit: at most 3 open security PRs/runs per repo
    const [openRuns] = await deps.db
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

    const runId = randomUUID()
    const vulnerabilityRepair: VulnerabilityRepair = {
      findingId: finding.id,
      packageName: finding.packageName,
      installedVersion: finding.installedVersion,
      fixedVersion: finding.fixedVersion,
      advisoryId: finding.advisoryId,
      cveAliases: finding.cveAliases ?? [],
      severity: finding.severity as 'critical' | 'high' | 'moderate' | 'low',
      targetBranch: repo.defaultBranch ?? 'main',
      targetSha: finding.scannedSha,
    }

    const queued = await deps.webhookStore.createQueuedRun({
      runId,
      repositoryId,
      sourceSha: finding.scannedSha,
      idempotencyKey: `security:${finding.id}:${finding.scannedSha}`,
      vulnerabilityRepair,
    })

    if (!queued) {
      return c.json({ error: 'Could not queue security heal run' }, 500)
    }

    await deps.db
      .update(securityFindings)
      .set({
        status: 'fixing',
        runId: queued,
        updatedAt: new Date(),
      })
      .where(eq(securityFindings.id, finding.id))

    return c.json({ runId: queued, status: 'queued' }, 201)
  })

  return route
}
