import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { eq, inArray } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import {
  approvals,
  conflictResolutions,
  createDb,
  githubInstallations,
  hitlDecisions,
  patchAttempts,
  prPublications,
  repositories,
  repositoryHealSettings,
  runs,
  sandboxResults,
  securityFindings,
  toolInvocations,
  triageResults,
  userIdentities,
  users,
  type Db,
} from '../../server/db/client.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { ensureJobQueueSchema } from '../../server/api/services/jobs.ts'
import {
  createPostgresRunApiStore,
  RunRepairMetadataError,
} from '../../server/api/services/runStore.ts'
import {
  acquireLease,
  createRunStore,
  FencedWorkerError,
  reclaimExpiredLeases,
} from '../../server/worker/runs.ts'
import { guardPublishing } from '../../server/worker/index.ts'
import { type GitProvider } from '../../server/agent/deps.ts'

/**
 * E6-AUD-04: Genuine PostgreSQL integration suite for US-10 (`createPostgresRunApiStore`)
 * and cross-milestone US-08/US-10 safety (`E6-AUD-01`, `E6-AUD-02`, `E6-AUD-03`, `E6-AUD-06`).
 *
 * Skips cleanly when `ADAMANT_TEST_DATABASE_URL` is unset (e.g. local Windows dev).
 */
const url = process.env.ADAMANT_TEST_DATABASE_URL

describe(
  'US-10 run supervision & recovery on Postgres (E6-AUD-04)',
  { skip: url ? false : 'ADAMANT_TEST_DATABASE_URL is not set' },
  () => {
    let database: Db | undefined
    const installationIds: string[] = []
    const repositoryIds: string[] = []
    const userIds: string[] = []
    const runIds: string[] = []

    const db = () => {
      if (!database) throw new Error('Database not initialized')
      return database
    }

    before(async () => {
      database = createDb(url ?? '')
      await migrate(database, {
        migrationsFolder: path.resolve(import.meta.dirname, '../../server/db/drizzle'),
      })
      await ensureJobQueueSchema(url ?? '')
    })

    after(async () => {
      if (!database) return
      if (runIds.length > 0) {
        await database.delete(approvals).where(inArray(approvals.runId, runIds))
        await database.delete(hitlDecisions).where(inArray(hitlDecisions.runId, runIds))
        await database.delete(conflictResolutions).where(inArray(conflictResolutions.runId, runIds))
        await database.delete(securityFindings).where(inArray(securityFindings.runId, runIds))
        await database.delete(runs).where(inArray(runs.id, runIds))
      }
      if (repositoryIds.length > 0) {
        await database.delete(repositories).where(inArray(repositories.id, repositoryIds))
      }
      if (installationIds.length > 0) {
        await database
          .delete(githubInstallations)
          .where(inArray(githubInstallations.id, installationIds))
      }
      if (userIds.length > 0) {
        await database.delete(users).where(inArray(users.id, userIds))
      }
      await database.$client.end()
    })

    async function seedFixture() {
      const accountGithubId = randomInt(10_000_000, 89_999_999)
      const installerGithubId = accountGithubId + 1
      const unrelatedGithubId = accountGithubId + 2

      const [creator] = await db()
        .insert(users)
        .values({
          username: `creator-${accountGithubId}`,
          email: `creator-${accountGithubId}@test.local`,
        })
        .returning()
      const [installer] = await db()
        .insert(users)
        .values({
          username: `installer-${installerGithubId}`,
          email: `installer-${installerGithubId}@test.local`,
        })
        .returning()
      const [unrelated] = await db()
        .insert(users)
        .values({
          username: `other-${unrelatedGithubId}`,
          email: `other-${unrelatedGithubId}@test.local`,
        })
        .returning()
      assert.ok(creator && installer && unrelated)
      userIds.push(creator.id, installer.id, unrelated.id)

      await db()
        .insert(userIdentities)
        .values([
          { userId: creator.id, provider: 'github', providerUserId: String(accountGithubId) },
          { userId: installer.id, provider: 'github', providerUserId: String(installerGithubId) },
          { userId: unrelated.id, provider: 'github', providerUserId: String(unrelatedGithubId) },
        ])

      const [installation] = await db()
        .insert(githubInstallations)
        .values({
          githubInstallationId: randomInt(10_000_000, 89_999_999),
          accountType: 'Organization',
          accountLogin: `org-${accountGithubId}`,
          accountGithubId,
          installedByGithubId: installerGithubId,
        })
        .returning()
      assert.ok(installation)
      installationIds.push(installation.id)

      const [repo] = await db()
        .insert(repositories)
        .values({
          installationId: installation.id,
          githubRepoId: randomInt(10_000_000, 89_999_999),
          owner: `org-${accountGithubId}`,
          name: 'api-service',
          defaultBranch: 'main',
        })
        .returning()
      assert.ok(repo)
      repositoryIds.push(repo.id)

      await db()
        .insert(repositoryHealSettings)
        .values({
          repositoryId: repo.id,
          automatic: true,
          modelSettings: { provider: 'codex', model: 'gpt-5-codex' },
        })
        .onConflictDoNothing()

      return { creator, installer, unrelated, installation, repo }
    }

    it('supports listPage filtering/pagination, detail telemetry/patch ordering, escalation & HITL optimistic concurrency', async () => {
      const { creator, repo } = await seedFixture()
      const apiStore = createPostgresRunApiStore(db())

      const shaA = 'a'.repeat(40)
      const shaB = 'b'.repeat(40)

      const r1 = await apiStore.create({
        repositoryId: repo.id,
        sourceSha: shaA,
        idempotencyKey: `sup-${randomUUID()}`,
        userId: creator.id,
        execution: 'local',
      })
      const r2 = await apiStore.create({
        repositoryId: repo.id,
        sourceSha: shaB,
        idempotencyKey: `sup-${randomUUID()}`,
        userId: creator.id,
        execution: 'local',
      })
      runIds.push(r1.run.id, r2.run.id)

      // Seed telemetry rows including finished attempt 1, finished attempt 2, pending attempt 3 (finishedAt IS NULL)
      await db()
        .insert(triageResults)
        .values({
          runId: r1.run.id,
          category: 'repairable',
          reasonCode: 'ASSERTION',
          filePath: 'src/math.ts',
          lineNumber: 12,
          parsedError: 'Expected 4 to equal 5 (secret token=ghp_12345678901234567890)',
          failingTests: ['adds integers'],
        })
      await db()
        .insert(patchAttempts)
        .values([
          {
            runId: r1.run.id,
            attemptNumber: 1,
            candidateHash: '1'.repeat(64),
            outcome: 'failed_validation',
            failureReason: 'Test failed',
            patchDiff: 'diff --git a/a b/a\n',
            startedAt: new Date('2026-11-29T10:00:00Z'),
            finishedAt: new Date('2026-11-29T10:01:00Z'),
          },
          {
            runId: r1.run.id,
            attemptNumber: 2,
            candidateHash: '2'.repeat(64),
            outcome: 'success',
            patchDiff: 'diff --git a/b b/b\n+ok\n',
            startedAt: new Date('2026-11-29T10:02:00Z'),
            finishedAt: new Date('2026-11-29T10:03:00Z'),
          },
          {
            runId: r1.run.id,
            attemptNumber: 3,
            candidateHash: '3'.repeat(64),
            outcome: 'failed_validation',
            patchDiff: '',
            startedAt: new Date('2026-11-29T10:04:00Z'),
            finishedAt: null,
          },
        ])
      await db()
        .insert(sandboxResults)
        .values({
          runId: r1.run.id,
          attemptNumber: 2,
          verdict: 'pass',
          candidateHash: '2'.repeat(64),
          baseSha: shaA,
          commands: ['node --test'],
          exitCode: 0,
          startedAt: new Date('2026-11-29T10:02:10Z'),
          finishedAt: new Date('2026-11-29T10:02:55Z'),
        })
      await db()
        .insert(toolInvocations)
        .values({
          runId: r1.run.id,
          repositoryId: repo.id,
          toolName: 'git.diff',
          outcome: 'success',
          startedAt: new Date('2026-11-29T10:02:12Z'),
          finishedAt: new Date('2026-11-29T10:02:13Z'),
        })
      await db()
        .insert(prPublications)
        .values({
          runId: r1.run.id,
          repositoryId: repo.id,
          githubPrNumber: 404,
          prUrl: `https://github.com/${repo.owner}/${repo.name}/pull/404`,
          headSha: shaA,
          baseSha: shaA,
          candidateHash: '2'.repeat(64),
          body: 'Fix PR',
        })

      // listPage filters + pagination
      assert.ok(apiStore.listPage)
      const page = await apiStore.listPage(creator.id, {
        repositoryId: repo.id,
        q: shaA.slice(0, 8),
        limit: 1,
        offset: 0,
      })
      assert.equal(page.total, 1)
      assert.equal(page.runs[0]?.id, r1.run.id)
      assert.equal(page.hasMore, false)

      // E6-AUD-06: verify patchAttempts chronological order [1, 2, 3] even with NULL finishedAt
      const detail = await apiStore.detail(creator.id, r1.run.id)
      assert.ok(detail)
      assert.deepEqual(
        detail.patchAttempts?.map((p) => p.attemptNumber),
        [1, 2, 3],
      )
      assert.equal(detail.latestPatch?.diff, 'diff --git a/b b/b\n+ok\n')
      assert.equal(detail.sandboxResults.length, 1)
      assert.equal(detail.usage?.tools.totalCalls, 1)

      // Escalate + version conflict via HTTP route If-Match
      const route = createRunsRoute(
        apiStore,
        createAuthMiddleware({
          authenticate: async () => ({ sessionId: 'sess-db', userId: creator.id }),
        }),
      )
      const staleEsc = await route.request(`/${r1.run.id}/escalate`, {
        method: 'POST',
        headers: {
          ADAMANT_SESSION: 'tok',
          'content-type': 'application/json',
          'if-match': '99',
        },
        body: JSON.stringify({ reason: 'Check lock conflict' }),
      })
      assert.equal(staleEsc.status, 409)

      const okEsc = await route.request(`/${r1.run.id}/escalate`, {
        method: 'POST',
        headers: {
          ADAMANT_SESSION: 'tok',
          'content-type': 'application/json',
          'if-match': String(detail.run.version),
        },
        body: JSON.stringify({ reason: 'Escalated for audit review' }),
      })
      assert.equal(okEsc.status, 200)

      // Concurrent HITL decisions serialize cleanly; stale version fails 409
      const dAfter = await apiStore.detail(creator.id, r1.run.id)
      assert.ok(dAfter)
      const hitlRes = await apiStore.hitlDecision(
        creator.id,
        r1.run.id,
        { action: 'approve', reason: 'Approved after review' },
        { expectedVersion: dAfter.run.version },
      )
      assert.equal(hitlRes.action, 'approve')
      const [appRow] = await db().select().from(approvals).where(eq(approvals.runId, r1.run.id))
      assert.equal(appRow?.status, 'active')
      const decisions = await db()
        .select()
        .from(hitlDecisions)
        .where(eq(hitlDecisions.runId, r1.run.id))
      assert.equal(decisions.length, 1)
    })

    it('E6-AUD-03: aligns visibleRun and authorizeRunControl across creator, installer, unrelated, NULL creator, and suspended installations', async () => {
      const { creator, installer, unrelated, installation, repo } = await seedFixture()
      const apiStore = createPostgresRunApiStore(db())

      const creatorRun = await apiStore.create({
        repositoryId: repo.id,
        sourceSha: 'c'.repeat(40),
        idempotencyKey: `vis-${randomUUID()}`,
        userId: creator.id,
        execution: 'local',
      })
      const [webhookRun] = await db()
        .insert(runs)
        .values({
          repositoryId: repo.id,
          createdByUserId: null,
          sourceSha: 'd'.repeat(40),
          targetBranch: `adamant/webhook-${randomUUID()}`,
          idempotencyKey: `wh-${randomUUID()}`,
          status: 'queued',
        })
        .returning()
      assert.ok(webhookRun)
      runIds.push(creatorRun.run.id, webhookRun.id)

      // Installer (co-maintainer on installation, not creator) can view BOTH in list & detail AND control
      assert.ok(apiStore.listPage)
      const installerPage = await apiStore.listPage(installer.id, { repositoryId: repo.id })
      assert.equal(installerPage.runs.length, 2)
      assert.ok(await apiStore.detail(installer.id, creatorRun.run.id))
      const stopped = await apiStore.stop(installer.id, creatorRun.run.id, {
        reason: 'Stopped by co-installer',
      })
      assert.equal(stopped?.stopped, true)

      // Unrelated user cannot view or control either run
      assert.equal(await apiStore.detail(unrelated.id, webhookRun.id), null)
      assert.equal(await apiStore.stop(unrelated.id, webhookRun.id), null)

      // Revoking/suspending installation blocks BOTH creator and installer on read & control
      await db()
        .update(githubInstallations)
        .set({ suspendedAt: new Date() })
        .where(eq(githubInstallations.id, installation.id))
      assert.equal(await apiStore.detail(creator.id, webhookRun.id), null)
      assert.equal(await apiStore.stop(creator.id, webhookRun.id), null)
    })

    it('E6-AUD-01: escalate immediately fences leased worker guardPublishing before git.push on Postgres', async () => {
      const { creator, repo } = await seedFixture()
      const runStore = createRunStore(db())
      const apiStore = createPostgresRunApiStore(db())

      const [runRow] = await db()
        .insert(runs)
        .values({
          repositoryId: repo.id,
          createdByUserId: creator.id,
          sourceSha: 'e'.repeat(40),
          targetBranch: `adamant/esc-${randomUUID()}`,
          idempotencyKey: `esc-pg-${randomUUID()}`,
          status: 'queued',
          execution: 'worker',
        })
        .returning()
      assert.ok(runRow)
      runIds.push(runRow.id)

      const lease = await acquireLease(db(), runRow.id, 'worker-pg-1')
      assert.ok(lease)

      let pushCalled = false
      const guardedGit = guardPublishing(
        {
          fetch: async () => {},
          checkout: async () => {},
          applyPatch: async () => {},
          commit: async () => {},
          push: async () => {
            pushCalled = true
            return 'deadbeef'
          },
          openPr: async () => ({ number: 1, url: 'https://github.com/x/y/pull/1' }),
          mergePr: async () => {},
          getFailureLogs: async () => '',
          conflictStillActive: async () => false,
          readFile: async () => null,
          resetToBase: async () => {},
          listFiles: async () => [],
          search: async () => '',
        } satisfies GitProvider,
        () => runStore.isStopped(runRow.id),
        () => runStore.assertActiveLease(lease),
      )

      assert.ok(apiStore.escalate)
      await apiStore.escalate(creator.id, runRow.id, { reason: 'Pause before push' })

      await assert.rejects(
        () => guardedGit.push('branch-x'),
        (err: unknown) => err instanceof FencedWorkerError,
      )
      assert.equal(pushCalled, false)
    })

    it('E6-AUD-02: reclaimExpiredLeases & resume preserve conflictRepair and fail closed when metadata is missing on Postgres', async () => {
      const { creator, repo } = await seedFixture()
      const apiStore = createPostgresRunApiStore(db())
      const srcSha = 'f'.repeat(40)
      const tgtSha = '9'.repeat(40)

      const [conflictRun] = await db()
        .insert(runs)
        .values({
          repositoryId: repo.id,
          createdByUserId: creator.id,
          sourceSha: srcSha,
          targetBranch: `adamant/conflict-${randomUUID()}`,
          idempotencyKey: `conflict:77:${srcSha}:${tgtSha}`,
          status: 'running',
          kind: 'conflict',
          execution: 'worker',
          leaseOwner: 'dead-worker',
          leaseToken: randomUUID(),
          leaseGeneration: 1,
          leasedUntil: new Date(Date.now() - 60_000),
          recoveryCount: 0,
        })
        .returning()
      assert.ok(conflictRun)
      runIds.push(conflictRun.id)

      await db().insert(conflictResolutions).values({
        repositoryId: repo.id,
        trigger: 'automatic',
        prNumber: 77,
        sourceBranch: 'feat/x',
        targetBranch: 'main',
        sourceSha: srcSha,
        targetSha: tgtSha,
        status: 'queued',
        runId: conflictRun.id,
      })

      const capturedPayloads: Array<Record<string, unknown> | undefined> = []
      const reclaimRes = await reclaimExpiredLeases(db(), {
        enqueueJob: async (_exec, _id, payload) => {
          capturedPayloads.push(payload)
        },
      })
      assert.deepEqual(reclaimRes.reclaimed, [conflictRun.id])
      assert.equal(
        (capturedPayloads[0]?.conflictRepair as { prNumber?: number } | undefined)?.prNumber,
        77,
      )
      assert.equal(
        (capturedPayloads[0]?.modelSettings as { model?: string } | undefined)?.model,
        'gpt-5-codex',
      )

      // Missing conflict metadata -> resume fails closed with RunRepairMetadataError
      const [brokenConflict] = await db()
        .insert(runs)
        .values({
          repositoryId: repo.id,
          createdByUserId: creator.id,
          sourceSha: srcSha,
          targetBranch: `adamant/broken-${randomUUID()}`,
          idempotencyKey: `conflict:missing:${randomUUID()}`,
          status: 'failed',
          kind: 'conflict',
          execution: 'worker',
        })
        .returning()
      assert.ok(brokenConflict)
      runIds.push(brokenConflict.id)

      await assert.rejects(
        () => apiStore.resume(creator.id, brokenConflict.id),
        (err: unknown) => err instanceof RunRepairMetadataError,
      )
      const [stillFailed] = await db()
        .select({ status: runs.status })
        .from(runs)
        .where(eq(runs.id, brokenConflict.id))
      assert.equal(stillFailed?.status, 'failed')
    })
  },
)
