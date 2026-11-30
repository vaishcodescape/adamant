import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CANONICAL_LIFECYCLE_EVENTS,
  mapRawAuditEventToCanonical,
  OBSERVABILITY_STAGES,
  RunDetailSchema,
  RunObservabilitySummarySchema,
} from '@adamant/contract'

describe('E8 US-01 — Canonical Lifecycle Event Model', () => {
  it('covers all core repair stages and maps legacy audit events deterministically', () => {
    for (const stage of [
      'intake',
      'authorization',
      'reproduction',
      'generation',
      'validation',
      'recovery',
      'lease',
      'cancellation',
      'evidence',
      'git',
      'publication',
      'failure',
    ] as const) {
      assert.ok(OBSERVABILITY_STAGES.includes(stage))
    }

    assert.ok(CANONICAL_LIFECYCLE_EVENTS.includes('incident.received'))
    assert.ok(CANONICAL_LIFECYCLE_EVENTS.includes('candidate.rejected'))

    assert.deepEqual(mapRawAuditEventToCanonical('run.queued'), {
      canonicalType: 'incident.received',
      stage: 'intake',
      uncertain: false,
    })
    assert.deepEqual(mapRawAuditEventToCanonical('run.started'), {
      canonicalType: 'lease.acquired',
      stage: 'lease',
      uncertain: false,
    })
    assert.deepEqual(mapRawAuditEventToCanonical('run.reclaimed'), {
      canonicalType: 'recovery.reclaimed',
      stage: 'recovery',
      uncertain: false,
    })
    assert.deepEqual(mapRawAuditEventToCanonical('run.sandboxed', { verdict: 'pass' }), {
      canonicalType: 'validation.passed',
      stage: 'validation',
      uncertain: false,
    })
    assert.deepEqual(mapRawAuditEventToCanonical('run.sandboxed', { verdict: 'timeout' }), {
      canonicalType: 'validation.interrupted',
      stage: 'validation',
      uncertain: false,
    })
    assert.deepEqual(mapRawAuditEventToCanonical('run.pr_opened'), {
      canonicalType: 'pr.opened',
      stage: 'publication',
      uncertain: false,
    })
    assert.deepEqual(mapRawAuditEventToCanonical('custom.untracked_event'), {
      canonicalType: 'evidence.recorded',
      stage: 'evidence',
      uncertain: true,
    })
  })

  it('validates strict RunObservabilitySummarySchema & optional extension on RunDetailSchema', () => {
    const valid = RunObservabilitySummarySchema.parse({
      correlationId: 'corr-abc-123',
      timeline: [],
      leaseEvents: [],
      validation: {
        stages: ['test'],
        total: 10,
        passed: 10,
        failed: 0,
        skipped: 0,
        durationMs: 120,
        environment: 'local-subprocess',
        completeness: 'complete',
        failureSummary: null,
      },
      gitPublication: {
        branch: 'adamant/run-1',
        patchApplied: true,
        commitCreated: true,
        pushedHeadSha: null,
        remoteReconciled: false,
        prNumber: null,
        prUrl: null,
        operations: ['commit'],
        failures: [],
      },
      failureClassification: null,
      modelRetries: 0,
      modelFailureClass: null,
    })
    assert.equal(valid.correlationId, 'corr-abc-123')

    const parsedDetail = RunDetailSchema.safeParse({
      run: {
        id: 'r1',
        repositoryId: 'repo1',
        sourceSha: 'a'.repeat(40),
        targetBranch: 'adamant/r1',
        status: 'queued',
        version: 1,
        createdAt: '2026-11-30T10:00:00.000Z',
        updatedAt: '2026-11-30T10:00:00.000Z',
      },
      auditEvents: [],
      sandboxResults: [],
      prPublication: null,
      latestPatch: null,
    })
    assert.equal(parsedDetail.success, true)
  })
})
