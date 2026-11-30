import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type ApiRunDetail, type AuditEvent } from '../../../packages/desktop-contract/src/index.ts'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'

const supervision = await import(`${SRC}/lib/heals/supervision.ts`)
const timelineMod = await import(`${SRC}/components/heals/heal-timeline.ts`)
const diffMod = await import(`${SRC}/lib/diff.ts`)

const baseDetail = (status: ApiRunDetail['run']['status'], withPr = false): ApiRunDetail => ({
  run: {
    id: 'run-12345678',
    repositoryId: 'repo-1',
    sourceSha: 'a'.repeat(40),
    targetBranch: 'adamant/run-12345678',
    status,
    kind: 'ci',
    version: 3,
    createdAt: '2026-11-29T10:00:00.000Z',
    updatedAt: '2026-11-29T10:05:30.000Z',
    recoveryCount: 2,
    workerState: 'expired',
    hasUntestedCandidate: true,
  },
  auditEvents: [],
  sandboxResults: [],
  prPublication: withPr
    ? {
        number: 12,
        url: 'https://github.com/acme/repo/pull/12',
        headSha: 'b'.repeat(40),
        body: 'Fix body',
      }
    : null,
  latestPatch: null,
  worker: {
    state: 'expired',
    leaseOwner: 'worker-1',
    leaseGeneration: 2,
    leasedUntil: '2026-11-29T10:04:00.000Z',
    heartbeatAt: '2026-11-29T10:03:00.000Z',
    recoveryCount: 2,
    hasUntestedCandidate: true,
  },
  evidenceSummary: {
    testedChecks: ['pnpm test'],
    untestedNote: 'Candidate awaits clean verification',
    uncertainItems: ['Worker lease expired while active'],
    limitations: [],
    escalationReason: 'Flaky failure in auth check',
    cancellationReason: null,
    failureReason: null,
  },
  usage: {
    models: [
      {
        provider: 'anthropic',
        model: 'claude-3-7-sonnet',
        transport: 'api',
        requests: 3,
        inputTokens: 4000,
        cachedTokens: 1000,
        outputTokens: 600,
        reasoningTokens: 100,
        durationMs: 4200,
      },
    ],
    totals: {
      requests: 3,
      inputTokens: 4000,
      cachedTokens: 1000,
      outputTokens: 600,
      reasoningTokens: 100,
      durationMs: 4200,
    },
    tools: {
      totalCalls: 4,
      failedCalls: 1,
      byTool: [{ toolName: 'run_tests', count: 4, failedCount: 1 }],
    },
    cost: {
      status: 'unavailable',
      currency: null,
      amountUsd: null,
      methodology: 'Pricing table not configured for anthropic/claude-3-7-sonnet.',
    },
  },
})

describe('US-10 supervision UI logic', () => {
  it('computes valid control actions cleanly per run status and PR presence', () => {
    const running = supervision.getAvailableControls(baseDetail('running'))
    assert.deepEqual(running, {
      canCancel: true,
      canEscalate: true,
      canRetry: false,
      canDecideHitl: false,
      canApprove: false,
    })

    const hitlWithoutPr = supervision.getAvailableControls(baseDetail('awaiting_hitl', false))
    assert.equal(hitlWithoutPr.canDecideHitl, true)
    assert.equal(hitlWithoutPr.canApprove, false)

    const hitlWithPr = supervision.getAvailableControls(baseDetail('awaiting_hitl', true))
    assert.equal(hitlWithPr.canDecideHitl, true)
    assert.equal(hitlWithPr.canApprove, true)

    const aborted = supervision.getAvailableControls(baseDetail('aborted'))
    assert.equal(aborted.canRetry, true)
    assert.equal(aborted.canCancel, false)
    assert.equal(aborted.canEscalate, false)
  })

  it('never fabricates $0.00 cost when provider pricing is unavailable', () => {
    const cost = supervision.formatUsageCostDisplay(baseDetail('running').usage)
    assert.equal(cost.label, 'Unavailable')
    assert.match(cost.detail, /Pricing table not configured/)

    const missing = supervision.formatUsageCostDisplay(undefined)
    assert.equal(missing.label, 'Unavailable')
  })

  it('builds supervision overview with recovery count, expired lease state, and reasons', () => {
    const overview = supervision.buildSupervisionOverview(
      baseDetail('running'),
      { id: 'repo-1', owner: 'acme', name: 'widget', defaultBranch: 'main' },
      Date.parse('2026-11-29T10:02:05.000Z'),
    )
    assert.equal(overview.repositoryLabel, 'acme/widget')
    assert.equal(overview.recoveryCount, 2)
    assert.equal(overview.workerStateLabel, 'Expired lease (gen 2)')
    assert.equal(overview.hasUntestedCandidate, true)
    assert.equal(overview.escalationReason, 'Flaky failure in auth check')
    assert.equal(overview.durationLabel, '2m 5s (active)')
  })

  it('distinguishes optimistic version conflicts and unconfirmed disconnect errors without claiming success', () => {
    const disconnect = supervision.describeControlError(
      new Error("Adamant can't reach its server right now."),
    )
    assert.match(disconnect, /NOT retried automatically/i)

    const conflict = supervision.describeControlError(
      new Error('That changed while you were working on it.'),
    )
    assert.match(conflict, /latest version/i)
  })

  it('renders run.escalated and HITL decision events in the heal timeline', () => {
    const events: AuditEvent[] = [
      {
        id: 'ev-1',
        runId: 'run-12345678',
        eventType: 'run.escalated',
        payload: { reason: 'Human judgement required' },
        actorUserId: 'user-1',
        createdAt: '2026-11-29T10:01:00.000Z',
      },
      {
        id: 'ev-2',
        runId: 'run-12345678',
        eventType: 'run.hitl_feedback',
        payload: { reason: 'Add negative test case' },
        actorUserId: 'user-1',
        createdAt: '2026-11-29T10:02:00.000Z',
      },
    ]
    const timeline = timelineMod.buildHealTimeline({
      status: 'awaiting_hitl',
      events,
      prNumber: null,
    })
    const notes: string[] = timeline.groups.flatMap((group: { rows: { summary: string }[] }) =>
      group.rows.map((row) => row.summary),
    )
    assert.ok(
      notes.some((s: string) =>
        s.includes('Escalated for maintainer review: Human judgement required'),
      ),
    )
    assert.ok(
      notes.some((s: string) =>
        s.includes('Changes requested by maintainer: Add negative test case'),
      ),
    )
  })

  it('treats HTML/script payloads in unified diffs as literal plain text without executing markup', () => {
    const xssPatch = [
      'diff --git a/ui.tsx b/ui.tsx',
      '--- a/ui.tsx',
      '+++ b/ui.tsx',
      '@@ -1,1 +1,2 @@',
      ' const ok = 1',
      '+const bad = "<img src=x onerror=alert(1)><script>alert(2)</script>"',
    ].join('\n')
    const parsed = diffMod.parseUnifiedDiff(xssPatch)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0]?.added, 1)
    const addedLine = parsed[0]?.lines.find((l: { kind: string }) => l.kind === 'add')
    assert.equal(
      addedLine?.text,
      'const bad = "<img src=x onerror=alert(1)><script>alert(2)</script>"',
    )
  })

  it('keeps HistorySurface status filter aligned with active scope and drops out-of-scope selections', () => {
    const tasksQuery = supervision.resolveHistoryStatusQuery('tasks', 'awaiting_hitl')
    assert.equal(tasksQuery.effectiveStatusFilter, 'all')
    assert.equal(tasksQuery.availableStatuses.includes('awaiting_hitl'), false)
    assert.equal(tasksQuery.queryStatuses?.includes('awaiting_hitl'), false)
    assert.ok(tasksQuery.queryStatuses?.includes('running'))

    const messagesQuery = supervision.resolveHistoryStatusQuery('messages', 'awaiting_hitl')
    assert.equal(messagesQuery.effectiveStatusFilter, 'awaiting_hitl')
    assert.deepEqual(messagesQuery.queryStatuses, ['awaiting_hitl'])

    const allQuery = supervision.resolveHistoryStatusQuery('all', 'all')
    assert.equal(allQuery.effectiveStatusFilter, 'all')
    assert.equal(allQuery.queryStatuses, undefined)
  })
})
