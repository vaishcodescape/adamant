import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ValidationTelemetrySummarySchema } from '@adamant/contract'
import {
  parseValidationOutputCounts,
  parseValidationTelemetry,
} from '../../server/api/services/run-observability.ts'
import { exactTestCounts } from '../../server/shared/test-counts.ts'

describe('E8 US-04 — Validation Telemetry', () => {
  it('extracts stages, counts, duration, environment, and marks completeness=complete on full suite run', () => {
    const summary = parseValidationTelemetry({
      environment: 'node:22-slim',
      sandboxResults: [
        {
          verdict: 'pass',
          commands: [
            'pnpm install --frozen-lockfile',
            'pnpm typecheck',
            'node --test tests/*.test.ts',
          ],
          durationMs: 4820,
          output: [
            '▶ Suite',
            '  ✔ test one (2ms)',
            '  ✔ test two (3ms)',
            'ℹ tests 14',
            'ℹ pass 13',
            'ℹ fail 0',
            'ℹ skipped 1',
          ].join('\n'),
        },
      ],
    })

    assert.deepEqual(summary.stages, ['install', 'typecheck', 'test'])
    assert.equal(summary.total, 14)
    assert.equal(summary.passed, 13)
    assert.equal(summary.failed, 0)
    assert.equal(summary.skipped, 1)
    assert.equal(summary.durationMs, 4820)
    assert.equal(summary.environment, 'node:22-slim')
    assert.equal(summary.completeness, 'complete')
    assert.equal(summary.failureSummary, null)
    ValidationTelemetrySummarySchema.parse(summary)
  })

  it('parses Vitest, Pytest, and Mocha counts accurately without synthesizing missing values', () => {
    const vitest = parseValidationOutputCounts(' Tests  2 failed | 10 passed | 1 skipped (13)')
    assert.deepEqual(vitest, { total: 13, passed: 10, failed: 2, skipped: 1, partialSignal: false })

    const pytest = parseValidationOutputCounts('=== 7 passed, 1 failed in 0.89s ===')
    assert.deepEqual(pytest, { total: 8, passed: 7, failed: 1, skipped: 0, partialSignal: false })

    const mocha = parseValidationOutputCounts('  9 passing (240ms)\n  1 failing\n  2 pending')
    assert.deepEqual(mocha, { total: 12, passed: 9, failed: 1, skipped: 2, partialSignal: false })
  })

  it('parses the TAP summary node --test prints outside a terminal', () => {
    // What `node --test` printed in a GitHub Actions run and in the heal sandbox.
    const tap = [
      'not ok 1 - applyDiscount',
      '1..1',
      '# tests 2',
      '# suites 1',
      '# pass 1',
      '# fail 1',
      '# cancelled 0',
      '# skipped 0',
      '# todo 0',
      '# duration_ms 114.369548',
    ].join('\n')
    assert.deepEqual(parseValidationOutputCounts(tap), {
      total: 2,
      passed: 1,
      failed: 1,
      skipped: 0,
      partialSignal: false,
    })
    assert.deepEqual(exactTestCounts(tap), { total: 2, passed: 1, failed: 1, skipped: 0 })
    assert.equal(exactTestCounts('# pass 3'), null, 'a partial summary is not reported as exact')
  })

  it('reads a run as complete from the counts its run.sandboxed event carries', () => {
    const summary = parseValidationTelemetry({
      sandboxResults: [{ verdict: 'pass', commands: ['npm test'], attemptNumber: 1 }],
      auditEvents: [
        {
          id: 'ev-sandboxed',
          eventType: 'run.sandboxed',
          createdAt: '2026-12-02T00:00:00.000Z',
          payload: {
            stage: 'sandbox',
            attempt: 1,
            verdict: 'pass',
            total: 2,
            passed: 2,
            failed: 0,
          },
        },
      ],
    })
    assert.equal(summary.completeness, 'complete')
    assert.equal(summary.passed, 2)
    assert.equal(summary.total, 2)
  })

  it('marks completeness=partial on timeout, fast-check-only runs, or uncounted output and redacts failure snippets', () => {
    const timedOut = parseValidationTelemetry({
      sandboxResults: [
        {
          verdict: 'timeout',
          commands: ['npm ci --no-audit', 'npm test'],
          durationMs: 60_000,
          output: 'Error: timed out while running suite with token=secret-tok-123',
        },
      ],
    })
    assert.equal(timedOut.completeness, 'partial')
    assert.equal(timedOut.total, null)
    assert.ok((timedOut.failureSummary ?? '').includes('[redacted]'))
    assert.ok(!(timedOut.failureSummary ?? '').includes('secret-tok-123'))
    ValidationTelemetrySummarySchema.parse(timedOut)

    const fastCheck = parseValidationTelemetry({
      auditEvents: [
        {
          id: 'ev-1',
          eventType: 'run.sandboxed',
          createdAt: '2026-11-30T16:00:00.000Z',
          payload: {
            verdict: 'pass',
            fastCheckOnly: true,
            passed: 3,
            failed: 0,
            total: 3,
            stages: ['focus'],
            durationMs: 900,
          },
        },
      ],
    })
    assert.equal(fastCheck.completeness, 'partial')
    assert.equal(fastCheck.passed, 3)
    ValidationTelemetrySummarySchema.parse(fastCheck)
  })

  it('marks completeness=unknown when no validation telemetry exists', () => {
    const empty = parseValidationTelemetry({})
    assert.equal(empty.completeness, 'unknown')
    assert.deepEqual(empty.stages, [])
    assert.equal(empty.total, null)
    assert.equal(empty.passed, null)
    assert.equal(empty.failed, null)
    assert.equal(empty.durationMs, null)
    ValidationTelemetrySummarySchema.parse(empty)
  })
})
