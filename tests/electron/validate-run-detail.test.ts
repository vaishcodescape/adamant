import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BadResponseError, runDetail } from '../../apps/desktop/src/main/validate.mts'

const run = {
  id: 'run-1',
  repositoryId: 'repo-1',
  sourceSha: 'a'.repeat(40),
  targetBranch: 'adamant/run-1',
  status: 'awaiting_hitl',
  version: 3,
  createdAt: '2026-11-10T10:00:00.000Z',
  updatedAt: '2026-11-10T10:05:00.000Z',
}

const full = {
  run,
  auditEvents: [],
  sandboxResults: [
    { attempt: 1, verdict: 'fail', durationMs: 4200, createdAt: '2026-11-10T10:02:00.000Z' },
    { attempt: 2, verdict: 'pass', durationMs: null, createdAt: '2026-11-10T10:04:00.000Z' },
  ],
  prPublication: {
    number: 97,
    url: 'https://github.com/vaishcodescape/adamant/pull/97',
    headSha: 'b'.repeat(40),
    body: 'Fixes the token check.',
  },
  latestPatch: {
    diff: '--- a/x\n+++ b/x\n',
    truncated: false,
    files: [{ path: 'x', additions: 1, deletions: 0 }],
  },
}

describe('runDetail', () => {
  it('keeps the sandbox results, the pull request and the patch', () => {
    const detail = runDetail(full)
    assert.deepEqual(
      detail.sandboxResults.map((result) => [result.attempt, result.verdict, result.durationMs]),
      [
        [1, 'fail', 4200],
        [2, 'pass', null],
      ],
    )
    assert.equal(detail.prPublication?.number, 97)
    assert.equal(detail.prPublication?.url, 'https://github.com/vaishcodescape/adamant/pull/97')
    assert.deepEqual(detail.latestPatch?.files, [{ path: 'x', additions: 1, deletions: 0 }])
  })

  it('reads an API from before those fields as no results, no pull request and no patch', () => {
    const detail = runDetail({ run, auditEvents: [] })
    assert.deepEqual(detail.sandboxResults, [])
    assert.equal(detail.prPublication, null)
    assert.equal(detail.latestPatch, null)
  })

  it('refuses a pull request link that is not https', () => {
    for (const url of [
      'http://github.com/x/y/pull/1',
      'javascript:alert(1)',
      'file:///etc/passwd',
    ]) {
      assert.throws(
        () => runDetail({ ...full, prPublication: { ...full.prPublication, url } }),
        BadResponseError,
        url,
      )
    }
  })

  it('refuses a sandbox verdict or a patch file it does not know the shape of', () => {
    assert.throws(
      () =>
        runDetail({
          ...full,
          sandboxResults: [{ attempt: 1, verdict: 'maybe', createdAt: run.createdAt }],
        }),
      BadResponseError,
    )
    assert.throws(
      () =>
        runDetail({
          ...full,
          latestPatch: { diff: '', truncated: false, files: [{ path: 'x', additions: -1 }] },
        }),
      BadResponseError,
    )
  })
})

describe('run summary pull request link', () => {
  it('passes on a GitHub pull request link and drops anything else', () => {
    const linked = runDetail({
      ...full,
      run: { ...run, prNumber: 97, prUrl: 'https://github.com/vaishcodescape/adamant/pull/97' },
    })
    assert.equal(linked.run.prUrl, 'https://github.com/vaishcodescape/adamant/pull/97')
    assert.equal(linked.run.prNumber, 97)
    for (const prUrl of ['https://evil.example/pull/97', 'javascript:alert(1)']) {
      const dropped = runDetail({ ...full, run: { ...run, prNumber: 97, prUrl } })
      assert.equal(dropped.run.prUrl, undefined)
      assert.equal(dropped.run.prNumber, undefined)
    }
  })
})

describe('US-10 extended supervision response parsing', () => {
  it('parses worker lease, triage, patch attempts, hitl decisions, usage, and list pagination metadata', async () => {
    const { hitlDecisionResult, runListPage } =
      await import('../../apps/desktop/src/main/validate.mts')

    const enriched = runDetail({
      ...full,
      run: {
        ...run,
        recoveryCount: 2,
        workerState: 'active',
        hasUntestedCandidate: true,
        escalationReason: 'Need review',
      },
      sandboxResults: [
        {
          attempt: 1,
          verdict: 'fail',
          durationMs: 4200,
          createdAt: '2026-11-10T10:02:00.000Z',
          candidateHash: 'sha256:abc',
          baseSha: 'a'.repeat(40),
          commands: ['pnpm test'],
          exitCode: 1,
          artifactRef: 's3://logs/1',
        },
      ],
      worker: {
        state: 'active',
        leaseOwner: 'worker-1',
        leaseGeneration: 3,
        leasedUntil: '2026-11-10T10:10:00.000Z',
        heartbeatAt: '2026-11-10T10:05:00.000Z',
        recoveryCount: 2,
        hasUntestedCandidate: true,
      },
      triage: {
        id: 'tri-1',
        category: 'repairable',
        reasonCode: 'assertion',
        filePath: 'src/a.ts',
        lineNumber: 10,
        parsedError: 'boom',
        failingTests: ['test A'],
        createdAt: '2026-11-10T10:01:00.000Z',
      },
      usage: {
        models: [],
        totals: {
          requests: 1,
          inputTokens: 100,
          cachedTokens: 0,
          outputTokens: 50,
          reasoningTokens: 0,
          durationMs: 900,
        },
        tools: { totalCalls: 1, failedCalls: 0, byTool: [] },
        cost: {
          status: 'unavailable',
          currency: null,
          amountUsd: null,
          methodology: 'No pricing table configured.',
        },
      },
    })

    assert.equal(enriched.run.recoveryCount, 2)
    assert.equal(enriched.worker?.leaseOwner, 'worker-1')
    assert.deepEqual(enriched.sandboxResults[0]?.commands, ['pnpm test'])
    assert.equal(enriched.triage?.filePath, 'src/a.ts')
    assert.equal(enriched.usage?.cost.status, 'unavailable')

    const page = runListPage({
      runs: [run],
      total: 10,
      limit: 1,
      offset: 0,
      hasMore: true,
    })
    assert.equal(page.total, 10)
    assert.equal(page.hasMore, true)

    const hitl = hitlDecisionResult({ decisionId: 'dec-1', action: 'approve', runId: 'run-1' })
    assert.equal(hitl.action, 'approve')
    assert.throws(() =>
      hitlDecisionResult({ decisionId: 'dec-1', action: 'bogus', runId: 'run-1' }),
    )
  })
})

describe('E8 US-09 observability summary validation', () => {
  it('validates canonical observability fields and drops unsafe non-https gitPublication PR URLs', () => {
    const parsed = runDetail({
      ...full,
      observability: {
        correlationId: 'corr-gui-123',
        timeline: [
          {
            id: 't1',
            occurredAt: '2026-11-30T10:00:00.000Z',
            sequence: 0,
            stage: 'intake',
            canonicalType: 'incident.received',
            rawType: 'run.queued',
            summary: 'Run queued',
            provenance: 'recorded_event',
            correlationId: 'corr-gui-123',
            attemptNumber: null,
            failureCategory: null,
          },
          {
            id: 'inferred:terminal:failed',
            occurredAt: '2026-11-30T10:05:00.000Z',
            sequence: 1,
            stage: 'failure',
            canonicalType: 'run.failed',
            rawType: 'inferred.failed',
            summary: 'Inferred failed state',
            provenance: 'inferred_state',
            correlationId: 'corr-gui-123',
            attemptNumber: null,
            failureCategory: 'validation',
          },
        ],
        leaseEvents: [
          {
            occurredAt: '2026-11-30T10:00:02.000Z',
            transition: 'acquired',
            workerId: 'worker-alpha',
            leaseGeneration: 1,
            recoveryCount: 0,
            detail: 'Acquired lease',
          },
        ],
        validation: {
          stages: ['install', 'test'],
          total: 10,
          passed: 9,
          failed: 1,
          skipped: 0,
          durationMs: 3100,
          environment: 'node:22-slim',
          completeness: 'partial',
          failureSummary: '1 suite timed out',
        },
        gitPublication: {
          branch: 'adamant/run-1',
          patchApplied: true,
          commitCreated: true,
          pushedHeadSha: 'b'.repeat(40),
          remoteReconciled: false,
          prNumber: 97,
          prUrl: 'http://insecure.example/pr/97',
          operations: ['git.commit_created'],
          failures: [],
        },
        failureClassification: {
          category: 'validation',
          confidence: 'medium',
          uncertain: true,
          summary: 'Partial suite failure',
          evidenceSources: ['sandbox:verdict=timeout'],
        },
        modelRetries: 1,
        modelFailureClass: 'rate_limited',
      },
    })

    assert.equal(parsed.observability?.correlationId, 'corr-gui-123')
    assert.equal(parsed.observability?.timeline.length, 2)
    assert.equal(parsed.observability?.timeline[1]?.provenance, 'inferred_state')
    assert.equal(parsed.observability?.validation.completeness, 'partial')
    assert.equal(parsed.observability?.gitPublication.prUrl, null)
    assert.equal(parsed.observability?.failureClassification?.uncertain, true)
    assert.equal(parsed.observability?.modelRetries, 1)
  })
})
