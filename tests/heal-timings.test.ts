import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeBreakdown,
  formatDuration,
  formatReport,
} from '../scripts/heal-timings.mjs'

describe('heal-timings script', () => {
  describe('formatDuration', () => {
    it('formats durations correctly for ms, seconds, and minutes', () => {
      assert.equal(formatDuration(null), '0 ms')
      assert.equal(formatDuration(NaN), '0 ms')
      assert.equal(formatDuration(50), '50 ms')
      assert.equal(formatDuration(1500), '1.5 s (1,500 ms)')
      assert.equal(formatDuration(75000), '1m 15s (75,000 ms)')
      assert.equal(formatDuration(125000), '2m 5s (125,000 ms)')
    })
  })

  describe('computeBreakdown', () => {
    it('throws when run is not provided', () => {
      // @ts-expect-error - testing invalid run argument
      assert.throws(() => computeBreakdown({ run: null }), /Run record is required/)
    })

    it('computes wall-clock total duration, stage breakdowns, sandbox results and model usage', () => {
      const run = {
        id: '11111111-1111-1111-1111-111111111111',
        kind: 'ci',
        status: 'completed',
        created_at: '2026-11-15T10:00:00.000Z',
        completed_at: '2026-11-15T10:02:30.000Z',
      }

      const auditEvents = [
        {
          event_type: 'run.retrieved',
          created_at: '2026-11-15T10:00:02.000Z',
          payload: { stage: 'retrieve', durationMs: 2000 },
        },
        {
          event_type: 'agent.run',
          created_at: '2026-11-15T10:00:45.000Z',
          payload: {
            requests: 3,
            durationMs: 40000,
            usage: { input: 12000, output: 800, cached: 5000, reasoning: 1200 },
          },
        },
        {
          event_type: 'model.call',
          created_at: '2026-11-15T10:01:00.000Z',
          payload: {
            durationMs: 5000,
            usage: { prompt_tokens: 3000, completion_tokens: 200 },
          },
        },
        {
          event_type: 'stage.custom_stage',
          created_at: '2026-11-15T10:01:10.000Z',
          payload: { durationMs: 1500 },
        },
      ]

      const sandboxResults = [
        {
          attempt_number: 1,
          candidate_hash: 'hash1',
          verdict: 'fail',
          exit_code: 1,
          started_at: '2026-11-15T10:01:15.000Z',
          finished_at: '2026-11-15T10:01:45.000Z',
          commands: ['pnpm test'],
        },
        {
          attempt_number: 2,
          candidate_hash: 'hash2',
          verdict: 'pass',
          exit_code: 0,
          started_at: '2026-11-15T10:02:00.000Z',
          finished_at: '2026-11-15T10:02:25.000Z',
          commands: ['pnpm test'],
        },
      ]

      const breakdown = computeBreakdown({ run, auditEvents, sandboxResults })

      assert.equal(breakdown.runId, run.id)
      assert.equal(breakdown.kind, 'ci')
      assert.equal(breakdown.status, 'completed')
      assert.equal(breakdown.totalDurationMs, 150000) // 2m 30s
      assert.equal(breakdown.attemptsCount, 2)

      // Stages
      assert.equal(breakdown.stages.retrieve?.durationMs, 2000)
      assert.equal(breakdown.stages.retrieve?.count, 1)
      assert.equal(breakdown.stages['agent.run']?.durationMs, 40000)
      assert.equal(breakdown.stages['model.call']?.durationMs, 5000)
      assert.equal(breakdown.stages.custom_stage?.durationMs, 1500)

      // Model
      assert.equal(breakdown.model.callCount, 4) // 3 from agent.run + 1 from model.call
      assert.equal(breakdown.model.durationMs, 45000)
      assert.equal(breakdown.model.usage.inputTokens, 15000)
      assert.equal(breakdown.model.usage.outputTokens, 1000)
      assert.equal(breakdown.model.usage.cachedTokens, 5000)
      assert.equal(breakdown.model.usage.reasoningTokens, 1200)

      // Sandbox
      assert.equal(breakdown.sandbox.attempts.length, 2)
      assert.equal(breakdown.sandbox.attempts[0]?.durationMs, 30000)
      assert.equal(breakdown.sandbox.attempts[1]?.durationMs, 25000)
      assert.equal(breakdown.sandbox.totalDurationMs, 55000)

      // Report
      const report = formatReport(breakdown)
      assert.ok(report.includes(run.id))
      assert.ok(report.includes('2m 30s'))
      assert.ok(report.includes('retrieve'))
      assert.ok(report.includes('Attempt 1: fail'))
      assert.ok(report.includes('Attempt 2: pass'))
      assert.ok(report.includes('Model Calls:     4'))
    })

    it('computes fallback total duration from audit events when completed_at is missing', () => {
      const run = {
        id: '22222222-2222-2222-2222-222222222222',
        kind: 'conflict',
        status: 'running',
        created_at: '2026-11-15T10:00:00.000Z',
      }

      const auditEvents = [
        {
          event_type: 'run.diagnosed',
          created_at: '2026-11-15T10:00:20.000Z',
          payload: { stage: 'diagnose', durationMs: 5000 },
        },
      ]

      const breakdown = computeBreakdown({ run, auditEvents, sandboxResults: [] })
      assert.equal(breakdown.kind, 'conflict')
      assert.equal(breakdown.totalDurationMs, 20000)
      assert.equal(breakdown.attemptsCount, 0)
    })
  })
})
