import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { FAILURE_CATEGORIES, FailureClassificationSchema } from '@adamant/contract'
import { classifyRunFailure } from '../../server/api/services/run-observability.ts'

describe('E8 US-07 — Failure Classification Taxonomy & Uncertainty', () => {
  it('classifies all 11 canonical failure categories cleanly with validated schema outputs', () => {
    const cases = [
      {
        expected: 'infrastructure',
        input: {
          run: { status: 'failed', failureReason: 'Docker daemon socket ECONNREFUSED' },
          auditEvents: [
            {
              id: '1',
              eventType: 'run.sandbox_unavailable',
              createdAt: '2026-11-30T10:00:00.000Z',
            },
          ],
        },
      },
      {
        expected: 'reproduction',
        input: {
          run: { status: 'not_reproduced', failureReason: 'Baseline test passed cleanly' },
          auditEvents: [
            { id: '2', eventType: 'run.not_reproduced', createdAt: '2026-11-30T10:00:00.000Z' },
          ],
        },
      },
      {
        expected: 'generation',
        input: {
          run: { status: 'failed', failureReason: 'Provider quota exhausted' },
          auditEvents: [
            {
              id: '3',
              eventType: 'run.provider_limited',
              createdAt: '2026-11-30T10:00:00.000Z',
              payload: { quota: true },
            },
          ],
        },
      },
      {
        expected: 'validation',
        input: {
          run: { status: 'failed', failureReason: 'Validation suite exited with exit code 1' },
          auditEvents: [
            {
              id: '4',
              eventType: 'run.sandboxed',
              createdAt: '2026-11-30T10:00:00.000Z',
              payload: { verdict: 'fail', reason: 'Tests failed in suite' },
            },
          ],
        },
      },
      {
        expected: 'security',
        input: {
          run: { status: 'failed', failureReason: 'Protected path modification rejected' },
          auditEvents: [
            {
              id: '5',
              eventType: 'patch.rejected',
              createdAt: '2026-11-30T10:00:00.000Z',
              payload: { reason: 'Security policy blocks protected path tests/auth.test.ts' },
            },
          ],
        },
      },
      {
        expected: 'authorization',
        input: {
          run: { status: 'failed', failureReason: 'Repository installation denied' },
          auditEvents: [
            { id: '6', eventType: 'repository.denied', createdAt: '2026-11-30T10:00:00.000Z' },
          ],
        },
      },
      {
        expected: 'git',
        input: {
          run: { status: 'failed', failureReason: 'Remote branch diverged before push' },
          auditEvents: [
            { id: '7', eventType: 'git.remote_diverged', createdAt: '2026-11-30T10:00:00.000Z' },
          ],
        },
      },
      {
        expected: 'github',
        input: {
          run: { status: 'failed', failureReason: 'GitHub API 422 creating PR' },
          auditEvents: [
            { id: '8', eventType: 'run.publish_failed', createdAt: '2026-11-30T10:00:00.000Z' },
          ],
        },
      },
      {
        expected: 'recovery',
        input: {
          run: { status: 'failed', failureReason: 'Max recoveries exceeded after worker fenced' },
          auditEvents: [
            { id: '9', eventType: 'lease.fenced', createdAt: '2026-11-30T10:00:00.000Z' },
          ],
        },
      },
      {
        expected: 'cancellation',
        input: {
          run: { status: 'stopped', failureReason: 'Maintainer stopped run' },
          auditEvents: [
            { id: '10', eventType: 'run.stopped', createdAt: '2026-11-30T10:00:00.000Z' },
          ],
        },
      },
      {
        expected: 'unclassified',
        input: {
          run: { status: 'failed', failureReason: 'Unexpected opaque anomaly' },
          auditEvents: [
            { id: '11', eventType: 'run.failed', createdAt: '2026-11-30T10:00:00.000Z' },
          ],
        },
      },
    ] as const

    const seen = new Set<string>()
    for (const c of cases) {
      const classified = classifyRunFailure(c.input)
      assert.ok(classified)
      FailureClassificationSchema.parse(classified)
      assert.equal(classified.category, c.expected)
      seen.add(classified.category)
    }

    assert.equal(seen.size, FAILURE_CATEGORIES.length)
  })

  it('marks ambiguous or competing evidence explicitly uncertain and scrubs secrets', () => {
    const ambiguous = classifyRunFailure({
      run: {
        status: 'failed',
        failureReason: 'Failure with ghp_1234567890abcdef12345678 without clear subsystem label',
      },
      auditEvents: [{ id: 'e1', eventType: 'run.failed', createdAt: '2026-11-30T12:00:00.000Z' }],
    })
    assert.ok(ambiguous)
    assert.equal(ambiguous.category, 'unclassified')
    assert.equal(ambiguous.confidence, 'low')
    assert.equal(ambiguous.uncertain, true)
    assert.ok(!(ambiguous.summary ?? '').includes('ghp_1234567890abcdef12345678'))
    assert.ok((ambiguous.summary ?? '').includes('[redacted]'))

    const conflicting = classifyRunFailure({
      run: { status: 'failed', failureReason: 'Worker errored mid-stage' },
      auditEvents: [
        {
          id: 'c1',
          eventType: 'run.sandboxed',
          createdAt: '2026-11-30T12:01:00.000Z',
          payload: { verdict: 'fail' },
        },
        {
          id: 'c2',
          eventType: 'run.sandboxed',
          createdAt: '2026-11-30T12:02:00.000Z',
          payload: { verdict: 'error' },
        },
      ],
    })
    assert.ok(conflicting)
    assert.equal(conflicting.uncertain, true)
    FailureClassificationSchema.parse(conflicting)
  })

  it('returns null on healthy or active runs with no failure indicators', () => {
    const healthy = classifyRunFailure({
      run: { status: 'succeeded', failureReason: null },
      auditEvents: [
        { id: 's1', eventType: 'run.succeeded', createdAt: '2026-11-30T13:00:00.000Z' },
      ],
    })
    assert.equal(healthy, null)
  })
})
