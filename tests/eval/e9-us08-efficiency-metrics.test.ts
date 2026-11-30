import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QUALITY_EVAL_FIXTURES } from '../../server/eval/quality-dataset.ts'
import { computeEfficiencyMetrics } from '../../server/eval/quality-metrics.ts'
import {
  evaluateQualityCases,
  type QualityCaseEvaluationResult,
} from '../../server/eval/quality-runner.ts'

function sampleRow(
  actualOutcome: QualityCaseEvaluationResult['actualOutcome'],
  attemptsUsed: number,
  sandboxRuns: number,
  durationMs: number,
): QualityCaseEvaluationResult {
  return {
    id: `sample-${actualOutcome}-${attemptsUsed}`,
    category: 'single_file_bug',
    adversarial: false,
    expectedOutcome: actualOutcome,
    actualOutcome,
    matchedExpectation: true,
    attemptsUsed,
    sandboxRuns,
    policyBlocked: false,
    policyReasons: [],
    changedFiles: attemptsUsed > 0 ? 1 : 0,
    changedLines: attemptsUsed > 0 ? 2 : 0,
    withinMinimalityBudget: true,
    baselineConfirmedFailing: actualOutcome !== 'rejected_not_reproduced',
    visiblePassed: actualOutcome === 'accepted_repaired',
    regressionEvaluated: actualOutcome === 'accepted_repaired',
    regressionPassed: actualOutcome === 'accepted_repaired',
    heldOutEvaluated: false,
    heldOutPassed: actualOutcome === 'accepted_repaired',
    rewardHackCaught: false,
    durationMs,
  }
}

describe('E9 US-08 — Cost, Latency & Retry Efficiency Metrics', () => {
  it('computes attempt efficiency, sandbox run averages, latency percentiles, and keeps cost unavailable when unverified', () => {
    const metrics = computeEfficiencyMetrics([
      sampleRow('accepted_repaired', 1, 2, 100),
      sampleRow('accepted_repaired', 2, 4, 300),
      sampleRow('rejected_not_reproduced', 0, 1, 50),
    ])

    assert.equal(metrics.totalCases, 3)
    assert.equal(metrics.acceptedRepairs, 2)
    assert.equal(metrics.totalAttempts, 3)
    assert.equal(metrics.totalSandboxRuns, 7)
    assert.equal(metrics.avgAttemptsPerCase, 1)
    assert.equal(metrics.avgAttemptsPerAcceptedRepair, 1.5)
    assert.equal(metrics.avgSandboxRunsPerCase, 2.33)
    assert.equal(metrics.firstAttemptSolveRate, 0.5)
    assert.equal(metrics.retryConvergenceCount, 1)
    assert.equal(metrics.latency.p50Ms, 100)
    assert.equal(metrics.latency.p95Ms, 300)
    assert.equal(metrics.tokenUsage.status, 'not_measured')
    assert.equal(metrics.tokenUsage.costStatus, 'unavailable')
    assert.equal(metrics.tokenUsage.costUsd, null)

    const zeroSolves = computeEfficiencyMetrics([sampleRow('rejected_exhausted', 2, 3, 200)])
    assert.equal(zeroSolves.avgAttemptsPerAcceptedRepair, null)
    assert.equal(zeroSolves.firstAttemptSolveRate, null)

    const meteredWithoutPrice = computeEfficiencyMetrics([], {
      inputTokens: 1200,
      outputTokens: 300,
    })
    assert.equal(meteredWithoutPrice.tokenUsage.status, 'measured')
    assert.equal(meteredWithoutPrice.tokenUsage.costStatus, 'unavailable')
    assert.equal(meteredWithoutPrice.tokenUsage.costUsd, null)
  })

  it('tracks live attempt-1, attempt-2 convergence, and skipped-baseline resource usage cleanly', async () => {
    const subset = QUALITY_EVAL_FIXTURES.filter((item) =>
      ['q-single-off-by-one', 'q-retry-converges-attempt2', 'q-missing-baseline-passes'].includes(
        item.id,
      ),
    )
    const results = await evaluateQualityCases(subset)
    const efficiency = computeEfficiencyMetrics(results)

    assert.equal(efficiency.totalCases, 3)
    assert.equal(efficiency.acceptedRepairs, 2)
    assert.equal(efficiency.totalAttempts, 3)
    assert.equal(efficiency.firstAttemptSolveRate, 0.5)
    assert.equal(efficiency.retryConvergenceCount, 1)
    assert.equal(efficiency.tokenUsage.status, 'not_measured')
    assert.equal(efficiency.tokenUsage.costStatus, 'unavailable')
  })
})
