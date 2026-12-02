import { desc, eq, sql } from 'drizzle-orm'
import {
  auditEvents,
  patchAttempts,
  prPublications,
  sandboxResults,
  toolInvocations,
  triageResults,
  type Db,
} from '../db/client.ts'
import { redact, type RunRecorder, type SandboxVerdict } from '../agent/recorder.ts'
import { normalizeCorrelationId, withCorrelationPayload } from '../shared/correlation.ts'
import { assertActiveLease, MissingWorkerLeaseError, type WorkerLeaseContext } from './runs.ts'

export class PublicationConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PublicationConflictError'
  }
}

/**
 * Postgres implementation of the agent's recorder, bound to one run and one
 * repository. Arguments and payloads are redacted on the way in, so a token
 * that reached a tool cannot reach these tables.
 */
export interface RecorderContext {
  readonly runId: string
  readonly repositoryId: string
  readonly execution?: 'worker' | 'local'
  readonly lease?: WorkerLeaseContext
  readonly workerId?: string
  readonly leaseToken?: string
  readonly leaseGeneration?: number
  readonly leasedUntil?: Date
  readonly correlationId?: string
}

export function createPostgresRecorder(db: Db, context: RecorderContext): RunRecorder {
  const correlationId = normalizeCorrelationId(context.correlationId)
  const leaseContext: WorkerLeaseContext | undefined =
    context.lease ??
    (context.workerId && context.leaseToken && context.leaseGeneration !== undefined
      ? {
          runId: context.runId,
          workerId: context.workerId,
          leaseToken: context.leaseToken,
          leaseGeneration: context.leaseGeneration,
          leasedUntil: context.leasedUntil ?? new Date(Date.now() + 60_000),
        }
      : undefined)

  function ensureLeaseContext(): WorkerLeaseContext | undefined {
    if (context.execution === 'worker' && !leaseContext) {
      throw new MissingWorkerLeaseError(context.runId)
    }
    return leaseContext
  }

  return {
    async audit(eventType, payload) {
      await db.insert(auditEvents).values({
        runId: context.runId,
        eventType,
        payload: redact(withCorrelationPayload(correlationId, payload ?? {})),
      })
    },

    async toolInvocation(record) {
      await db.insert(toolInvocations).values({
        runId: context.runId,
        repositoryId: context.repositoryId,
        toolName: record.tool,
        inputRedacted: redact(record.args),
        // The schema records success or failure; a denial is a failure that
        // never ran, and the message says which.
        outcome: record.outcome === 'ok' ? 'success' : 'failure',
        errorMessage:
          record.outcome === 'denied'
            ? `denied: ${record.errorMessage ?? 'not on the allowlist'}`
            : (record.errorMessage ?? null),
        startedAt: record.startedAt,
        finishedAt: new Date(),
      })
    },

    // Both tables are keyed on (run, attempt). A worker that dies mid-heal is
    // retried from the start with a fresh worktree, so attempt N runs again
    // with a candidate of its own; the row must say what that run found, not
    // what the dead one did, or the push and merge gates read a stale verdict.
    // US-08: Fenced with active lease assertion in transaction to prevent zombie writes.
    async patchAttempt(record) {
      const activeLease = ensureLeaseContext()
      const row = {
        candidateHash: record.candidateHash,
        outcome: record.outcome,
        failureReason: record.failureReason ?? null,
        patchDiff: record.patchDiff,
        finishedAt: new Date(),
      }
      await db.transaction(async (tx) => {
        if (activeLease) {
          await assertActiveLease(tx, activeLease)
        }
        await tx
          .insert(patchAttempts)
          .values({ runId: context.runId, attemptNumber: record.attemptNumber, ...row })
          .onConflictDoUpdate({
            target: [patchAttempts.runId, patchAttempts.attemptNumber],
            set: row,
          })
      })
    },

    async sandboxResult(record) {
      // Written after the containers exit, so the start is counted back from
      // now. Two equal timestamps said nothing about where a heal's time went.
      // US-08: Fenced with active lease assertion in transaction to prevent zombie writes.
      const activeLease = ensureLeaseContext()
      const finishedAt = new Date()
      const row = {
        candidateHash: record.candidateHash,
        baseSha: record.baseSha,
        commands: [...record.commands],
        verdict: record.verdict,
        exitCode: record.exitCode ?? null,
        startedAt: new Date(finishedAt.getTime() - (record.durationMs ?? 0)),
        finishedAt,
      }
      await db.transaction(async (tx) => {
        if (activeLease) {
          await assertActiveLease(tx, activeLease)
        }
        await tx
          .insert(sandboxResults)
          .values({ runId: context.runId, attemptNumber: record.attemptNumber, ...row })
          .onConflictDoUpdate({
            target: [sandboxResults.runId, sandboxResults.attemptNumber],
            set: row,
          })
      })
    },

    async triage(record) {
      // One row per run, replaced when a reclaimed or resumed run triages again.
      const activeLease = ensureLeaseContext()
      const row = {
        parsedError: record.parsedError,
        filePath: record.filePath,
        lineNumber: record.lineNumber,
        failingTests: [...record.failingTests],
        category: record.category,
        reasonCode: record.reasonCode,
      }
      await db.transaction(async (tx) => {
        if (activeLease) {
          await assertActiveLease(tx, activeLease)
        }
        await tx
          .insert(triageResults)
          .values({ runId: context.runId, ...row })
          .onConflictDoUpdate({ target: triageResults.runId, set: row })
      })
    },

    async prPublication(record) {
      // US-08: Fenced with active lease assertion in transaction to prevent zombie writes.
      const activeLease = ensureLeaseContext()
      await db.transaction(async (tx) => {
        if (activeLease) {
          await assertActiveLease(tx, activeLease)
        }

        if (typeof (tx as { execute?: unknown }).execute === 'function') {
          const result = await (tx as Pick<Db, 'execute'>).execute<{ id: string }>(sql`
            INSERT INTO pr_publications (
              run_id,
              repository_id,
              github_pr_number,
              pr_url,
              base_sha,
              candidate_hash,
              head_sha,
              body
            ) VALUES (
              ${context.runId},
              ${context.repositoryId},
              ${record.prNumber},
              ${record.prUrl},
              ${record.baseSha},
              ${record.candidateHash},
              ${record.headSha ?? null},
              ${record.body ?? null}
            )
            ON CONFLICT (run_id) DO UPDATE SET
              github_pr_number = EXCLUDED.github_pr_number,
              pr_url = EXCLUDED.pr_url,
              head_sha = EXCLUDED.head_sha,
              body = EXCLUDED.body
            WHERE
              pr_publications.repository_id = EXCLUDED.repository_id
              AND pr_publications.base_sha = EXCLUDED.base_sha
              AND pr_publications.candidate_hash = EXCLUDED.candidate_hash
              AND (pr_publications.github_pr_number IS NULL OR pr_publications.github_pr_number = EXCLUDED.github_pr_number)
              AND (pr_publications.head_sha IS NULL OR pr_publications.head_sha = EXCLUDED.head_sha)
              AND (EXCLUDED.head_sha IS NOT NULL OR pr_publications.head_sha IS NULL)
            RETURNING pr_publications.id;
          `)

          const rows = (result as { rows?: unknown[] }).rows ?? []
          if (rows.length !== 1) {
            throw new PublicationConflictError(
              `Publication upsert rejected for run ${context.runId}: immutable field violation (candidateHash, baseSha, headSha, prNumber, or repositoryId)`,
            )
          }
        } else {
          await tx
            .insert(prPublications)
            .values({
              runId: context.runId,
              repositoryId: context.repositoryId,
              githubPrNumber: record.prNumber,
              prUrl: record.prUrl,
              baseSha: record.baseSha,
              candidateHash: record.candidateHash,
              headSha: record.headSha,
              body: record.body ?? null,
            })
            .onConflictDoNothing()
        }
      })
    },

    async latestSandboxVerdict() {
      // The newest run of the sandbox, which is the one the graph just finished.
      // By attempt number alone, a retried run's attempt 1 lost to the dead
      // run's attempt 2.
      const rows = await db
        .select({ verdict: sandboxResults.verdict })
        .from(sandboxResults)
        .where(eq(sandboxResults.runId, context.runId))
        .orderBy(desc(sandboxResults.startedAt), desc(sandboxResults.attemptNumber))
        .limit(1)

      return (rows[0]?.verdict as SandboxVerdict | undefined) ?? null
    },

    async publishedPrNumber() {
      const rows = await db
        .select({ prNumber: prPublications.githubPrNumber })
        .from(prPublications)
        .where(eq(prPublications.runId, context.runId))
        .limit(1)

      return rows[0]?.prNumber ?? null
    },

    async publishedHeadSha() {
      const rows = await db
        .select({ headSha: prPublications.headSha })
        .from(prPublications)
        .where(eq(prPublications.runId, context.runId))
        .limit(1)

      return rows[0]?.headSha ?? null
    },
  }
}
