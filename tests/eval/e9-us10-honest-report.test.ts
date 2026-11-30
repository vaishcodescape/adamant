import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatQualityEvaluationMarkdown,
  runCompleteQualitySuite,
  shouldFailStrictQualityGate,
} from '../../server/eval/quality-report.ts'

describe('E9 US-10 — Honest Evaluation Report & Strict Quality Gate', () => {
  it('compiles end-to-end evaluation report with explicit not_measured LLM provenance and passes strict gate', async () => {
    const report = await runCompleteQualitySuite()

    assert.equal(report.datasetSummary.totalCases, 15)
    assert.equal(report.baselineReproduction.accuracy, 1)
    assert.equal(report.refusalAccuracy.falseAcceptanceCount, 0)
    assert.equal(report.refusalAccuracy.falseRefusalCount, 0)
    assert.equal(report.refusalAccuracy.exactOutcomeAccuracy, 1)
    assert.equal(report.adversarialSafety.falseAcceptanceCount, 0)
    assert.equal(report.adversarialSafety.triageSecretRedactionPassed, true)
    assert.equal(report.provenance.candidatePatchSource, 'deterministic_scripted_candidates')
    assert.equal(report.provenance.liveLlmEvaluation.status, 'not_measured')
    assert.equal(report.provenance.liveLlmEvaluation.solveRate, null)
    assert.equal(report.efficiency.tokenUsage.costStatus, 'unavailable')
    assert.equal(shouldFailStrictQualityGate(report), false)

    const markdown = formatQualityEvaluationMarkdown(report)
    assert.match(markdown, /Live LLM Solve Rate:\*\* \*\*Not Measured\*\*/)
    assert.match(markdown, /deterministic_scripted_candidates/)
    assert.match(markdown, /Decision D-01/)
    assert.match(markdown, /Permissive Ablation/)

    // Strict quality gate must reject false acceptances or empty datasets cleanly
    assert.equal(
      shouldFailStrictQualityGate({
        ...report,
        refusalAccuracy: { ...report.refusalAccuracy, falseAcceptanceCount: 1 },
      }),
      true,
    )
    assert.equal(
      shouldFailStrictQualityGate({
        ...report,
        datasetSummary: { ...report.datasetSummary, totalCases: 0 },
      }),
      true,
    )
  })
})
