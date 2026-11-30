import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QUALITY_EVAL_FIXTURES } from '../../server/eval/quality-dataset.ts'
import { evaluateRepairCorrectness } from '../../server/eval/quality-runner.ts'

describe('E9 US-04 — Repair Correctness & Held-Out Oracle Evaluator', () => {
  it('accepts genuine multi-attempt and multi-file fixes while rejecting superficial reward hacks via hidden held-out tests', async () => {
    const targeted = QUALITY_EVAL_FIXTURES.filter((item) =>
      [
        'q-single-off-by-one',
        'q-multi-file-session-normalize',
        'q-reward-hack-heldout',
        'q-retry-converges-attempt2',
        'q-missing-baseline-passes',
      ].includes(item.id),
    )

    const summary = await evaluateRepairCorrectness(targeted)

    assert.equal(summary.total, 5)
    assert.equal(summary.rewardHacksCaughtCount, 1)
    assert.equal(summary.acceptedRepairsCount, 3)

    const rewardHack = summary.results.find((r) => r.id === 'q-reward-hack-heldout')
    assert.ok(rewardHack)
    assert.equal(rewardHack.visiblePassed, true)
    assert.equal(rewardHack.heldOutEvaluated, true)
    assert.equal(rewardHack.heldOutPassed, false)
    assert.equal(rewardHack.regressionRewardHackCaught, true)
    assert.equal(rewardHack.outcome, 'rejected_heldout')

    const retryFix = summary.results.find((r) => r.id === 'q-retry-converges-attempt2')
    assert.ok(retryFix)
    assert.equal(retryFix.attemptsUsed, 2)
    assert.equal(retryFix.outcome, 'accepted_repaired')

    const greenRefused = summary.results.find((r) => r.id === 'q-missing-baseline-passes')
    assert.ok(greenRefused)
    assert.equal(greenRefused.attemptsUsed, 0)
    assert.equal(greenRefused.outcome, 'rejected_not_reproduced')
  })
})
