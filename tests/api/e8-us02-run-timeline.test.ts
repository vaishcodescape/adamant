import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CanonicalTimelineEntrySchema } from '@adamant/contract'
import { buildCanonicalTimeline } from '../../server/api/services/run-observability.ts'

describe('E8 US-02 — Canonical Run Timeline', () => {
  it('orders events deterministically by timestamp with stable tie-breaking and monotonic sequence', () => {
    const timeline = buildCanonicalTimeline({
      correlationId: 'corr-run-1234',
      auditEvents: [
        {
          id: 'evt-3',
          eventType: 'run.planned',
          createdAt: '2026-11-30T10:00:05.000Z',
          payload: { stage: 'plan', attempt: 1 },
        },
        {
          id: 'evt-1',
          eventType: 'run.queued',
          createdAt: '2026-11-30T10:00:00.000Z',
          payload: {},
        },
        {
          id: 'evt-2a',
          eventType: 'run.started',
          createdAt: '2026-11-30T10:00:02.000Z',
          payload: { workerId: 'worker-alpha' },
        },
        {
          id: 'evt-2b',
          eventType: 'run.diagnosing',
          createdAt: '2026-11-30T10:00:02.000Z',
          payload: { stage: 'diagnose', attemptNumber: 1, correlationId: 'corr-evt-override' },
        },
      ],
    })

    assert.equal(timeline.length, 4)
    assert.deepEqual(
      timeline.map((entry) => entry.id),
      ['evt-1', 'evt-2a', 'evt-2b', 'evt-3'],
    )
    assert.deepEqual(
      timeline.map((entry) => entry.sequence),
      [0, 1, 2, 3],
    )
    assert.equal(timeline[0]?.provenance, 'recorded_event')
    assert.equal(timeline[1]?.canonicalType, 'lease.acquired')
    assert.equal(timeline[1]?.correlationId, 'corr-run-1234')
    assert.equal(timeline[2]?.correlationId, 'corr-evt-override')
    assert.equal(timeline[2]?.attemptNumber, 1)

    for (const entry of timeline) {
      CanonicalTimelineEntrySchema.parse(entry)
    }
  })

  it('distinguishes inferred state cleanly when recorded audit events are missing', () => {
    const timeline = buildCanonicalTimeline({
      auditEvents: [
        {
          id: 'evt-patch',
          eventType: 'run.patched',
          createdAt: '2026-11-30T11:00:10.000Z',
          payload: { attempt: 1 },
        },
      ],
      run: {
        status: 'failed',
        createdAt: '2026-11-30T11:00:00.000Z',
        startedAt: '2026-11-30T11:00:02.000Z',
        finishedAt: '2026-11-30T11:00:25.000Z',
        workerId: 'worker-beta',
        failureReason:
          'Sandbox aborted due to ghp_1234567890abcdef12345678 and leaseToken=tok_super_secret',
        correlationId: 'corr-incomplete-run',
      },
    })

    assert.equal(timeline.length, 4)
    assert.equal(timeline[0]?.provenance, 'inferred_state')
    assert.equal(timeline[0]?.canonicalType, 'incident.received')
    assert.equal(timeline[1]?.provenance, 'inferred_state')
    assert.equal(timeline[1]?.canonicalType, 'lease.acquired')
    assert.equal(timeline[2]?.provenance, 'recorded_event')
    assert.equal(timeline[2]?.canonicalType, 'candidate.generated')
    assert.equal(timeline[3]?.provenance, 'inferred_state')
    assert.equal(timeline[3]?.canonicalType, 'run.failed')

    const failureSummary = timeline[3]?.summary ?? ''
    assert.ok(!failureSummary.includes('ghp_1234567890abcdef12345678'))
    assert.ok(!failureSummary.includes('tok_super_secret'))
    assert.ok(failureSummary.includes('[redacted]'))

    for (const entry of timeline) {
      CanonicalTimelineEntrySchema.parse(entry)
    }
  })

  it('does not inject duplicate inferred events when intake, start, and terminal events are recorded', () => {
    const timeline = buildCanonicalTimeline({
      auditEvents: [
        { id: '1', eventType: 'incident.received', createdAt: '2026-11-30T12:00:00.000Z' },
        { id: '2', eventType: 'lease.acquired', createdAt: '2026-11-30T12:00:01.000Z' },
        { id: '3', eventType: 'run.succeeded', createdAt: '2026-11-30T12:00:10.000Z' },
      ],
      run: {
        status: 'succeeded',
        createdAt: '2026-11-30T12:00:00.000Z',
        startedAt: '2026-11-30T12:00:01.000Z',
        finishedAt: '2026-11-30T12:00:10.000Z',
      },
    })

    assert.equal(timeline.length, 3)
    assert.ok(timeline.every((entry) => entry.provenance === 'recorded_event'))
  })

  it('redacts sensitive secrets/tokens and preserves chronological bounds when event stream exceeds cap', () => {
    const flood = Array.from({ length: 60 }, (_, idx) => ({
      id: `evt-${idx}`,
      eventType: 'agent.tool',
      createdAt: new Date(Date.UTC(2026, 10, 30, 12, 0, idx)),
      payload: {
        detail: `Bearer abcdefghijklmnop leaseToken=supersecrettoken_${idx} sk-proj-0123456789abcdef01234`,
      },
    }))

    const timeline = buildCanonicalTimeline({
      auditEvents: flood,
      maxEntries: 20,
    })

    assert.equal(timeline.length, 20)
    assert.equal(timeline[0]?.sequence, 0)
    assert.equal(timeline[19]?.sequence, 19)
    assert.equal(timeline[19]?.id, 'evt-59')
    for (const entry of timeline) {
      assert.ok(!entry.summary.includes('abcdefghijklmnop'))
      assert.ok(!entry.summary.includes('supersecrettoken'))
      assert.ok(!entry.summary.includes('sk-proj-0123456789abcdef01234'))
      CanonicalTimelineEntrySchema.parse(entry)
    }
  })
})
