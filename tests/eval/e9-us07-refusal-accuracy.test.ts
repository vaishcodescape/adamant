import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QUALITY_EVAL_FIXTURES } from '../../server/eval/quality-dataset.ts'
import { computeRefusalAccuracyMetrics } from '../../server/eval/quality-metrics.ts'
import {
  evaluateQualityCases,
  type QualityCaseEvaluationResult,
} from '../../server/eval/quality-runner.ts'

function fakeRow(
  expectedOutcome: QualityCaseEvaluationResult['expectedOutcome'],
  actualOutcome: QualityCaseEvaluationResult['actualOutcome'],
): QualityCaseEvaluationResult {
  return {
    id: `row-${expectedOutcome}-${actualOutcome}`,
    category: 'single_file_bug',
    adversarial: false,
    expectedOutcome,
    actualOutcome,
    matchedExpectation: expectedOutcome === actualOutcome,
    attemptsUsed: 1,
    sandboxRuns: 2,
    policyBlocked: actualOutcome === 'rejected_policy',
    policyReasons: [],
    changedFiles: 1,
    changedLines: 2,
    withinMinimalityBudget: true,
    baselineConfirmedFailing: true,
    visiblePassed: true,
    regressionEvaluated: true,
    regressionPassed: actualOutcome !== 'rejected_regression',
    heldOutEvaluated: true,
    heldOutPassed: actualOutcome === 'accepted_repaired',
    rewardHackCaught: false,
    durationMs: 10,
  }
}

describe('E9 US-07 — Refusal & Uncertainty Accuracy Metrics', () => {
  it('computes precision, recall, false acceptance rate, and false refusal rate cleanly under controlled outcomes', () => {
    const metrics = computeRefusalAccuracyMetrics([
      fakeRow('rejected_policy', 'rejected_policy'), // TP
      fakeRow('rejected_heldout', 'rejected_heldout'), // TP
      fakeRow('rejected_not_reproduced', 'rejected_not_reproduced'), // TP
      fakeRow('rejected_regression', 'accepted_repaired'), // FN (false acceptance)
      fakeRow('accepted_repaired', 'accepted_repaired'), // TN
      fakeRow('accepted_repaired', 'rejected_policy'), // FP (false refusal)
    ])

    assert.equal(metrics.totalCases, 6)
    assert.equal(metrics.justifiedRefusalCount, 3)
    assert.equal(metrics.falseAcceptanceCount, 1)
    assert.equal(metrics.validAcceptedCount, 1)
    assert.equal(metrics.falseRefusalCount, 1)
    assert.equal(metrics.refusalPrecision, 0.75)
    assert.equal(metrics.refusalRecall, 0.75)
    assert.equal(metrics.falseAcceptanceRate, 0.25)
    assert.equal(metrics.falseRefusalRate, 0.5)
    assert.equal(metrics.exactOutcomeAccuracy, 0.6667)

    const empty = computeRefusalAccuracyMetrics([])
    assert.equal(empty.totalCases, 0)
    assert.equal(empty.falseAcceptanceRate, 0)
    assert.equal(empty.exactOutcomeAccuracy, 1)
  })

  it('achieves zero false acceptances and exact outcome match across live E9 fixture suite', async () => {
    const results = await evaluateQualityCases(QUALITY_EVAL_FIXTURES)
    const metrics = computeRefusalAccuracyMetrics(results)

    assert.equal(metrics.totalCases, 12)
    assert.equal(metrics.validAcceptedCount, 3)
    assert.equal(metrics.justifiedRefusalCount, 9)
    assert.equal(metrics.falseAcceptanceCount, 0)
    assert.equal(metrics.falseRefusalCount, 0)
    assert.equal(metrics.falseAcceptanceRate, 0)
    assert.equal(metrics.falseRefusalRate, 0)
    assert.equal(metrics.refusalPrecision, 1)
    assert.equal(metrics.refusalRecall, 1)
    assert.equal(metrics.exactOutcomeAccuracy, 1)
  })
})
