import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getTableConfig } from 'drizzle-orm/pg-core'
import {
  ActivityEventEnvelopeSchema,
  PATCH_DIFF_MAX_LENGTH,
  PR_BODY_MAX_LENGTH,
  RunDetailSchema,
  RunKindSchema,
  RunStatusSchema,
  RunSummarySchema,
} from '@adamant/contract'
import { runs } from '../server/db/schema/runs.ts'

/** The quoted values of a `col in ('a','b')` check, as drizzle renders it. */
function checkValues(name: string): string[] {
  const check = getTableConfig(runs).checks.find((candidate) => candidate.name === name)
  assert.ok(check, `${name} is not a check on runs`)
  // Literal SQL arrives as StringChunk { value: string[] }; the column chunk is skipped.
  const rendered = check.value.queryChunks
    .map((chunk) =>
      typeof chunk === 'object' && 'value' in chunk && Array.isArray(chunk.value)
        ? chunk.value.join('')
        : '',
    )
    .join('')
  return [...rendered.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '')
}

const run = {
  id: 'run-1',
  repositoryId: 'repo-1',
  sourceSha: 'abc123',
  targetBranch: 'adamant/run-1',
  status: 'running',
  kind: 'ci',
  version: 2,
  createdAt: '2026-09-29T10:00:00.000Z',
  updatedAt: '2026-09-29T10:01:00.000Z',
} as const

const auditEvent = {
  id: 'event-1',
  runId: 'run-1',
  eventType: 'run.started',
  payload: { previousStatus: 'queued' },
  actorUserId: null,
  createdAt: '2026-09-29T10:01:00.000Z',
} as const

describe('@adamant/contract', () => {
  // toRunSummary parses every row through RunStatusSchema, so a status the
  // database accepts but the contract does not turns GET /runs into a 500.
  it('lists exactly the run statuses the runs table accepts', () => {
    assert.deepEqual([...RunStatusSchema.options].sort(), checkValues('runs_status_check').sort())
  })

  it('lists exactly the run kinds the runs table accepts', () => {
    assert.deepEqual([...RunKindSchema.options].sort(), checkValues('runs_kind_check').sort())
  })

  it('defaults kind to ci when absent', () => {
    const withoutKind: Record<string, unknown> = { ...run }
    delete withoutKind.kind
    assert.equal(RunSummarySchema.parse(withoutKind).kind, 'ci')
  })

  it('accepts valid run summaries and run details', () => {
    assert.deepEqual(RunSummarySchema.parse(run), run)
    const detail = {
      run,
      auditEvents: [auditEvent],
      sandboxResults: [],
      prPublication: null,
      latestPatch: null,
    }
    assert.deepEqual(RunDetailSchema.parse(detail), detail)
  })

  it('accepts a valid activity event envelope', () => {
    const event = {
      id: 'activity-1',
      type: 'audit.created',
      runId: 'run-1',
      occurredAt: '2026-09-29T10:01:00.000Z',
      payload: { auditEvent },
    }

    assert.deepEqual(ActivityEventEnvelopeSchema.parse(event), event)
  })

  it('rejects invalid statuses, timestamps, and extra fields', () => {
    assert.throws(() => RunSummarySchema.parse({ ...run, status: 'healing' }))
    assert.throws(() => RunSummarySchema.parse({ ...run, createdAt: 'not-a-date' }))
    assert.throws(() => RunSummarySchema.parse({ ...run, unexpected: true }))
  })

  it('rejects incomplete audit and activity events', () => {
    assert.throws(() =>
      RunDetailSchema.parse({ run, auditEvents: [{ ...auditEvent, payload: 'raw text' }] }),
    )
    assert.throws(() =>
      ActivityEventEnvelopeSchema.parse({
        id: 'activity-1',
        type: 'audit.created',
        runId: null,
        occurredAt: '2026-09-29T10:01:00.000Z',
      }),
    )
  })

  it('accepts the optional run progress fields', () => {
    const progress = {
      ...run,
      prNumber: 7,
      prUrl: 'https://github.com/acme/app/pull/7',
      sandboxVerdict: 'pass',
      attempts: 0,
    }
    assert.deepEqual(RunSummarySchema.parse(progress), progress)
  })

  it('rejects bad run progress fields', () => {
    assert.throws(() =>
      RunSummarySchema.parse({ ...run, prUrl: 'http://github.com/acme/app/pull/7' }),
    )
    assert.throws(() => RunSummarySchema.parse({ ...run, prNumber: 1.5 }))
    assert.throws(() => RunSummarySchema.parse({ ...run, prNumber: 0 }))
    assert.throws(() => RunSummarySchema.parse({ ...run, sandboxVerdict: 'maybe' }))
    assert.throws(() => RunSummarySchema.parse({ ...run, attempts: -1 }))
  })

  describe('run detail sandbox, PR and patch', () => {
    const full = {
      run,
      auditEvents: [auditEvent],
      sandboxResults: [
        { attempt: 1, verdict: 'fail', durationMs: 1200, createdAt: '2026-09-29T10:02:00.000Z' },
        { attempt: 2, verdict: 'pass', durationMs: null, createdAt: '2026-09-29T10:03:00.000Z' },
      ],
      prPublication: {
        number: 7,
        url: 'https://github.com/acme/app/pull/7',
        headSha: null,
        body: 'Fixes the build',
      },
      latestPatch: {
        diff: 'diff --git a/a.ts b/a.ts\n',
        truncated: false,
        files: [{ path: 'a.ts', additions: 1, deletions: 0 }],
      },
    }

    it('accepts a full detail', () => {
      assert.deepEqual(RunDetailSchema.parse(full), full)
    })

    it('rejects a detail without sandboxResults', () => {
      assert.throws(() => RunDetailSchema.parse({ ...full, sandboxResults: undefined }))
    })

    it('rejects extra keys inside prPublication and latestPatch', () => {
      assert.throws(() =>
        RunDetailSchema.parse({ ...full, prPublication: { ...full.prPublication, extra: 1 } }),
      )
      assert.throws(() =>
        RunDetailSchema.parse({ ...full, latestPatch: { ...full.latestPatch, extra: 1 } }),
      )
    })

    it('rejects a diff or PR body over the limit', () => {
      assert.throws(() =>
        RunDetailSchema.parse({
          ...full,
          latestPatch: { ...full.latestPatch, diff: 'x'.repeat(PATCH_DIFF_MAX_LENGTH + 1) },
        }),
      )
      assert.throws(() =>
        RunDetailSchema.parse({
          ...full,
          prPublication: { ...full.prPublication, body: 'x'.repeat(PR_BODY_MAX_LENGTH + 1) },
        }),
      )
    })
  })
})
