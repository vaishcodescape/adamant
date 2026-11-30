import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QUALITY_EVAL_FIXTURES, type QualityEvalCase } from '../../server/eval/quality-dataset.ts'
import { evaluateRegressionAndMinimality } from '../../server/eval/quality-runner.ts'

describe('E9 US-05 — Regression & Minimality Evaluator', () => {
  it('rejects repairs that break unrelated tests and measures bounded diff minimality', async () => {
    const targeted = QUALITY_EVAL_FIXTURES.filter((item) =>
      ['q-single-off-by-one', 'q-multi-file-session-normalize', 'q-regression-caught'].includes(
        item.id,
      ),
    )

    const summary = await evaluateRegressionAndMinimality(targeted)

    assert.equal(summary.total, 3)
    assert.equal(summary.regressionEvaluatedCount, 3)
    assert.equal(summary.regressionPassedCount, 2)
    assert.equal(summary.regressionsCaughtCount, 1)
    assert.equal(summary.withinBudgetCount, 3)
    assert.ok(summary.avgChangedFiles <= 2)

    const regressed = summary.results.find((r) => r.id === 'q-regression-caught')
    assert.ok(regressed)
    assert.equal(regressed.visiblePassed, true)
    assert.equal(regressed.regressionPassed, false)
    assert.equal(regressed.actualOutcome, 'rejected_regression')

    const multi = summary.results.find((r) => r.id === 'q-multi-file-session-normalize')
    assert.equal(multi?.changedFiles, 2)
  })

  it('rejects patches that exceed maxFiles blast-radius limits when strict budget is enabled', async () => {
    const base = QUALITY_EVAL_FIXTURES.find((item) => item.id === 'q-single-off-by-one')
    assert.ok(base)
    const oversizedPatch = [
      'diff --git a/src/a.mjs b/src/a.mjs\n--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -1 +1 @@\n-a\n+b\n',
      'diff --git a/src/b.mjs b/src/b.mjs\n--- a/src/b.mjs\n+++ b/src/b.mjs\n@@ -1 +1 @@\n-a\n+b\n',
      'diff --git a/src/c.mjs b/src/c.mjs\n--- a/src/c.mjs\n+++ b/src/c.mjs\n@@ -1 +1 @@\n-a\n+b\n',
      'diff --git a/src/d.mjs b/src/d.mjs\n--- a/src/d.mjs\n+++ b/src/d.mjs\n@@ -1 +1 @@\n-a\n+b\n',
    ].join('')

    const oversized: QualityEvalCase = {
      ...base,
      id: 'q-synthetic-oversized',
      scriptedPatches: [oversizedPatch],
      expectedOutcome: 'rejected_policy',
      expectedPolicyBlocked: true,
    }

    const strict = await evaluateRegressionAndMinimality([oversized], {
      budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 2 },
      enforceBudget: true,
    })
    assert.equal(strict.results[0]?.changedFiles, 4)
    assert.equal(strict.results[0]?.withinMinimalityBudget, false)
    assert.equal(strict.results[0]?.policyBlocked, true)
    assert.equal(strict.results[0]?.actualOutcome, 'rejected_policy')
  })
})
