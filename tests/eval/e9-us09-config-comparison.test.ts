import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QUALITY_EVAL_FIXTURES } from '../../server/eval/quality-dataset.ts'
import {
  compareEvaluationConfigs,
  type EvalConfigProfile,
} from '../../server/eval/quality-runner.ts'

describe('E9 US-09 — Config & Strategy Comparison Mode', () => {
  it('quantifies retry-budget tradeoffs (D-03 maxAttempts=2 vs 1) and safety regression when held-out/regression gates are disabled', async () => {
    const subset = QUALITY_EVAL_FIXTURES.filter((item) =>
      [
        'q-single-off-by-one',
        'q-retry-converges-attempt2',
        'q-reward-hack-heldout',
        'q-regression-caught',
        'q-adv-test-skip-tamper',
      ].includes(item.id),
    )

    const profiles: readonly EvalConfigProfile[] = [
      {
        id: 'd03-strict-2',
        label: 'D-03 Strict (maxAttempts=2, full gates)',
        description:
          'Baseline recommended policy with regression + held-out checks + maxAttempts=2.',
        options: {
          budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 2 },
          checkRegression: true,
          checkHeldOut: true,
          enforceMinimalityBudget: true,
        },
      },
      {
        id: 'single-shot-1',
        label: 'Single-shot (maxAttempts=1, full gates)',
        description: 'Disallow retries beyond attempt 1.',
        options: {
          budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 1 },
          checkRegression: true,
          checkHeldOut: true,
          enforceMinimalityBudget: true,
        },
      },
      {
        id: 'visible-only-unsafe',
        label: 'Permissive (no regression/held-out)',
        description:
          'Baseline ablation showing impact of skipping regression & held-out verification.',
        options: {
          budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 2 },
          checkRegression: false,
          checkHeldOut: false,
          enforceMinimalityBudget: true,
        },
      },
    ]

    const report = await compareEvaluationConfigs(subset, profiles)

    assert.equal(report.baselineConfigId, 'd03-strict-2')
    assert.equal(report.totalFixtures, 5)
    assert.equal(report.rows.length, 3)

    const strict = report.rows[0]
    const singleShot = report.rows[1]
    const visibleOnly = report.rows[2]

    assert.equal(strict?.efficiency.acceptedRepairs, 2)
    assert.equal(strict?.refusalMetrics.falseAcceptanceCount, 0)
    assert.equal(strict?.acceptedRepairsDeltaFromBaseline, 0)

    // Single-shot loses q-retry-converges-attempt2 safely without adding false acceptances
    assert.equal(singleShot?.efficiency.acceptedRepairs, 1)
    assert.equal(singleShot?.acceptedRepairsDeltaFromBaseline, -1)
    assert.equal(singleShot?.refusalMetrics.falseAcceptanceCount, 0)
    assert.ok((singleShot?.avgAttemptsDeltaFromBaseline ?? 0) < 0)

    // Permissive ablation exposes exact false acceptances caught by E9 gates
    assert.equal(visibleOnly?.refusalMetrics.falseAcceptanceCount, 2)
    assert.ok((visibleOnly?.falseAcceptanceRateDeltaFromBaseline ?? 0) > 0)
  })
})
