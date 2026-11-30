import { describe, expect, it } from 'vitest'
import { type ApiRunDetail } from '@adamant/desktop-contract'
import { buildReviewPacket } from '@/lib/heals/review-packet'

function baseDetail(overrides: Partial<ApiRunDetail> = {}): ApiRunDetail {
  return {
    run: {
      id: 'run-e11-01',
      repositoryId: 'repo-1',
      sourceSha: 'deadbeef1234567890abcdef1234567890abcdef',
      targetBranch: 'adamant/run-e11-01',
      status: 'awaiting_hitl',
      kind: 'ci',
      version: 3,
      createdAt: '2026-11-30T10:00:00.000Z',
      updatedAt: '2026-11-30T10:04:00.000Z',
    },
    auditEvents: [],
    sandboxResults: [
      {
        attempt: 0,
        verdict: 'fail',
        durationMs: 1200,
        createdAt: '2026-11-30T10:00:30.000Z',
        commands: ['npm test'],
        exitCode: 1,
      },
      {
        attempt: 1,
        verdict: 'pass',
        durationMs: 1450,
        createdAt: '2026-11-30T10:02:15.000Z',
        candidateHash: 'aabbccdd11223344',
        commands: ['npm test'],
        exitCode: 0,
      },
    ],
    patchAttempts: [
      {
        id: 'pa-1',
        attemptNumber: 1,
        candidateHash: 'aabbccdd11223344',
        outcome: 'passed',
        failureReason: null,
        startedAt: '2026-11-30T10:01:00.000Z',
        finishedAt: '2026-11-30T10:02:15.000Z',
        createdAt: '2026-11-30T10:01:00.000Z',
      },
    ],
    triage: {
      id: 'tr-1',
      category: 'test_failure',
      reasonCode: 'ASSERTION',
      filePath: 'src/math.ts',
      lineNumber: 12,
      parsedError: 'Expected 4, got 3',
      failingTests: ['adds integers'],
      createdAt: '2026-11-30T10:00:15.000Z',
    },
    prPublication: {
      number: 42,
      url: 'https://github.com/vaishcodescape/adamant/pull/42',
      headSha: 'cafe1234',
      body: '## Summary\nFixes addition',
    },
    latestPatch: {
      diff: 'diff --git a/src/math.ts b/src/math.ts',
      files: [{ path: 'src/math.ts', additions: 2, deletions: 1 }],
      truncated: false,
    },
    usage: {
      models: [],
      totals: {
        requests: 1,
        inputTokens: 500,
        cachedTokens: 0,
        outputTokens: 120,
        reasoningTokens: 0,
        durationMs: 900,
      },
      tools: { totalCalls: 2, failedCalls: 0, byTool: [] },
      cost: {
        status: 'unavailable',
        currency: null,
        amountUsd: null,
        methodology: 'No pricing configured.',
      },
    },
    evidenceSummary: {
      testedChecks: ['npm test'],
      untestedNote: null,
      uncertainItems: [],
      limitations: ['Awaiting authorized maintainer review before publication can proceed.'],
      escalationReason: null,
      cancellationReason: null,
      failureReason: null,
    },
    observability: {
      correlationId: 'corr-e11-1',
      timeline: [],
      leaseEvents: [],
      validation: {
        stages: ['baseline', 'candidate'],
        total: 10,
        passed: 10,
        failed: 0,
        skipped: 0,
        durationMs: 1450,
        environment: 'docker-sandbox',
        completeness: 'complete',
        failureSummary: null,
      },
      gitPublication: {
        branch: 'adamant/run-e11-01',
        patchApplied: true,
        commitCreated: true,
        pushedHeadSha: 'cafe1234',
        remoteReconciled: true,
        prNumber: 42,
        prUrl: 'https://github.com/vaishcodescape/adamant/pull/42',
        operations: ['commit', 'push', 'pr'],
        failures: [],
      },
      failureClassification: null,
      modelRetries: 0,
      modelFailureClass: null,
    },
    ...overrides,
  }
}

describe('GUI Unit: E11 US-01 Repair Review Information Architecture', () => {
  it('assembles all nine canonical reviewer facets with honest provenance and autoMerge disabled', () => {
    const packet = buildReviewPacket(baseDetail(), { owner: 'vaishcodescape', name: 'adamant' })

    expect(packet.originalFailure.repositoryLabel).toBe('vaishcodescape/adamant')
    expect(packet.originalFailure.shortSha).toBe('deadbeef')
    expect(packet.originalFailure.triage?.failingTests).toEqual(['adds integers'])

    expect(packet.reproductionEvidence.status).toBe('reproduced')
    expect(packet.reproductionEvidence.provenanceLabel).toBe('Sandbox Container')
    expect(packet.reproductionEvidence.baselineAttempt?.attemptNumber).toBe(0)

    expect(packet.candidateAttempts.map((a) => a.attemptNumber)).toEqual([0, 1])

    expect(packet.patchDiff.present).toBe(true)
    expect(packet.patchDiff.withinBoundedLimits).toBe(true)
    expect(packet.patchDiff.addedLines).toBe(2)
    expect(packet.patchDiff.removedLines).toBe(1)
    expect(packet.patchDiff.protectedFilesTouched).toEqual([])

    expect(packet.validationResults.completeness).toBe('complete')
    expect(packet.validationResults.passed).toBe(10)
    expect(packet.validationResults.skipped).toBe(0)

    expect(packet.securityResults.autoMergeAllowed).toBe(false)
    expect(packet.securityResults.protectedPathsClean).toBe(true)

    expect(packet.finalPr.number).toBe(42)
    expect(packet.finalPr.url).toBe('https://github.com/vaishcodescape/adamant/pull/42')

    expect(packet.reviewStatus.awaitingHumanDecision).toBe(true)
    expect(packet.reviewStatus.controls.canApprove).toBe(true)
    expect(packet.reviewStatus.costLabel).toBe('Unavailable')
    expect(packet.limitations.some((l) => l.id === 'cost-unavailable')).toBe(true)
  })

  it('flags protected path touches, skipped tests, and untested security candidates cleanly', () => {
    const baseObs = baseDetail().observability
    expect(baseObs).toBeDefined()
    if (!baseObs) return
    const detail = baseDetail({
      run: {
        ...baseDetail().run,
        kind: 'security',
        hasUntestedCandidate: true,
      },
      latestPatch: {
        diff: '',
        files: [
          { path: '.github/workflows/ci.yml', additions: 5, deletions: 2 },
          { path: 'src/app.ts', additions: 100, deletions: 60 },
        ],
        truncated: false,
      },
      observability: {
        ...baseObs,
        validation: {
          stages: ['unit'],
          total: 8,
          passed: 6,
          failed: 0,
          skipped: 2,
          durationMs: 400,
          environment: 'docker-sandbox',
          completeness: 'partial',
          failureSummary: null,
        },
      },
    })

    const packet = buildReviewPacket(detail, { owner: 'vaishcodescape', name: 'adamant' })
    expect(packet.securityResults.kind).toBe('security')
    expect(packet.securityResults.hasUntestedCandidate).toBe(true)
    expect(packet.securityResults.protectedPathsClean).toBe(false)
    expect(packet.patchDiff.withinBoundedLimits).toBe(false)
    expect(packet.limitations.some((l) => l.id === 'untested-candidate')).toBe(true)
    expect(packet.limitations.some((l) => l.id === 'skipped-tests')).toBe(true)
    expect(packet.limitations.some((l) => l.id === 'protected-files-touched')).toBe(true)
  })

  it('strips unsafe non-https PR URLs from finalPr', () => {
    const packet = buildReviewPacket(
      baseDetail({
        prPublication: {
          number: 99,
          url: 'javascript:alert(1)',
          headSha: null,
          body: null,
        },
      }),
      null,
    )
    expect(packet.finalPr.url).toBeNull()
  })
})
