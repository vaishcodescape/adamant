import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildPrBody, buildPrReviewPacketSummary, type PrContent } from '../../server/agent/pr.ts'

function samplePrContent(overrides: Partial<PrContent> = {}): PrContent {
  return {
    runId: 'run-pr-e11',
    failure: {
      firstError: 'AssertionError: expected 2 to equal 3',
      location: 'src/calc.ts:10',
      failingTests: ['adds cleanly'],
      excerpt: 'AssertionError: expected 2 to equal 3',
    },
    diagnostics: 'Addition returned a - b instead of a + b.',
    plan: 'Replace subtraction with addition in src/calc.ts.',
    commands: ['pnpm test'],
    attemptNumber: 2,
    repository: { owner: 'vaishcodescape', name: 'adamant', branch: 'main' },
    baseSha: '0123456789abcdef0123456789abcdef01234567',
    patch: [
      'diff --git a/src/calc.ts b/src/calc.ts',
      '--- a/src/calc.ts',
      '+++ b/src/calc.ts',
      '@@ -1 +1 @@',
      '-return a - b',
      '+return a + b',
    ].join('\n'),
    ...overrides,
  }
}

describe('E11 US-01: PR Review Packet Summary & Body Additive Compatibility', () => {
  it('computes structured PrReviewPacketSummary with honest limitations and bounded scope check', () => {
    const summary = buildPrReviewPacketSummary(
      samplePrContent({
        kind: 'security',
        unverifiedCandidate: true,
        validationCounts: { passed: 9, failed: 0, skipped: 1, total: 10 },
      }),
    )

    assert.equal(summary.runId, 'run-pr-e11')
    assert.equal(summary.kind, 'security')
    assert.equal(summary.unverifiedCandidate, true)
    assert.equal(summary.fileCount, 1)
    assert.equal(summary.linesAdded, 1)
    assert.equal(summary.linesRemoved, 1)
    assert.equal(summary.withinBoundedScope, true)
    assert.equal(summary.reviewStatus, 'awaiting_human_review')
    assert.ok(summary.limitations.some((line) => /inconclusive/i.test(line)))
    assert.ok(summary.limitations.some((line) => /1 test\(s\) were skipped/i.test(line)))
  })

  it('includes validation counts and extra limitations in buildPrBody when explicitly provided', () => {
    const body = buildPrBody(
      samplePrContent({
        validationCounts: { passed: 4, failed: 0, skipped: 2, total: 6 },
        additionalLimitations: ['Docker oracle ran on smoke target only'],
      }),
    )
    assert.match(body, /`4 passed`, `0 failed`, `2 skipped` \(6 total\)/)
    assert.match(body, /Docker oracle ran on smoke target only/)
  })
})
