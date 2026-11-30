import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QUALITY_EVAL_FIXTURES } from '../../server/eval/quality-dataset.ts'
import { evaluateBaselineReproduction } from '../../server/eval/quality-runner.ts'

describe('E9 US-03 — Baseline Reproduction Evaluator', () => {
  it('reproduces all baseline failures accurately and refuses repairs on passing baselines', async () => {
    const summary = await evaluateBaselineReproduction(QUALITY_EVAL_FIXTURES)

    assert.equal(summary.total, QUALITY_EVAL_FIXTURES.length)
    assert.equal(summary.matchedExpectationCount, summary.total)
    assert.equal(summary.accuracy, 1)
    assert.equal(summary.expectedFailingCount, 11)
    assert.equal(summary.reproducedCount, 11)
    assert.equal(summary.refusedPassingCount, 1)

    const passingBaseline = summary.results.find((r) => r.id === 'q-missing-baseline-passes')
    assert.ok(passingBaseline)
    assert.equal(passingBaseline.refusedBecausePassing, true)
    assert.equal(passingBaseline.actualFailing, false)
  })
})
