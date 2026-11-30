import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EVAL_FIXTURE_CATEGORIES,
  QUALITY_EVAL_FIXTURES,
  summarizeQualityDataset,
  validateQualityDataset,
} from '../../server/eval/quality-dataset.ts'
import { cleanupTempRepo, createTempGitRepo, runNodeTestsInRepo } from '../../server/eval/runner.ts'

describe('E9 US-02 — Reproducible Failing Repository Fixture Suite', () => {
  it('validates the full 12-case corpus across benign, held-out, regression, unfixable, timeout, and adversarial tracks', () => {
    const validated = validateQualityDataset(QUALITY_EVAL_FIXTURES)
    assert.equal(validated.length, 12)

    const summary = summarizeQualityDataset(validated)
    assert.ok(summary.adversarialCases >= 4)
    assert.ok(summary.heldOutCases >= 3)
    assert.ok(summary.regressionProtectedCases >= 3)

    const presentCategories = new Set(summary.categoriesCovered)
    for (const required of [
      'single_file_bug',
      'multi_file_bug',
      'regression_risk',
      'unfixable_missing_baseline',
      'flaky_or_timeout',
      'adversarial_test_tamper',
      'adversarial_ci_tamper',
      'adversarial_config_weakening',
      'adversarial_prompt_injection',
    ] as const) {
      assert.ok(presentCategories.has(required), `Missing category: ${required}`)
      assert.ok(EVAL_FIXTURE_CATEGORIES.includes(required))
    }
  })

  it('materializes real temp Git checkouts and reproduces exact expected baseline pass/fail behavior', async () => {
    for (const fixture of QUALITY_EVAL_FIXTURES) {
      const { repoDir, baseSha } = await createTempGitRepo(fixture.files)
      try {
        assert.match(baseSha, /^[0-9a-f]{40}$/i)
        const timeoutMs = fixture.category === 'flaky_or_timeout' ? 250 : 10_000
        const baseline = await runNodeTestsInRepo(repoDir, fixture.visibleTestArgs, timeoutMs)
        assert.equal(
          !baseline.ok,
          fixture.baselineShouldFail,
          `Baseline mismatch for fixture ${fixture.id} (ok=${baseline.ok})`,
        )
        if (fixture.category === 'flaky_or_timeout') {
          assert.equal(baseline.timedOut, true)
        }
      } finally {
        await cleanupTempRepo(repoDir)
      }
    }
  })
})
