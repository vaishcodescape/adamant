import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { describe, expect, it, vi } from 'vitest'
import { type ApiRunDetail } from '@adamant/desktop-contract'
import { HealSurface } from '@/components/heals/heal-surface'
import { HealChangesPane } from '@/components/heals/panes/changes-pane'
import { HealPullRequestPane } from '@/components/heals/panes/pull-request-pane'
import { HealSandboxPane } from '@/components/heals/panes/sandbox-pane'
import { buildReviewPacket } from '@/lib/heals/review-packet'
import { useHealViewStore } from '@/stores/heals/heal-view-store'
import { renderWithProviders } from './test-utils'

const signedInUser = {
  state: 'signed-in' as const,
  apiUrl: 'http://localhost:8787',
  user: {
    id: 'u-e11-walk',
    username: 'github_reviewer',
    name: 'Reviewer',
    email: null,
    providers: ['github'],
  },
}

const sampleWalkthroughDetail: ApiRunDetail = {
  run: {
    id: 'run-walk-e11',
    repositoryId: 'repo-1',
    sourceSha: 'deadbeef1234567890abcdef1234567890abcdef',
    targetBranch: 'adamant/run-walk-e11',
    status: 'awaiting_hitl',
    kind: 'security',
    version: 3,
    recoveryCount: 1,
    hasUntestedCandidate: true,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:05:00.000Z',
  },
  auditEvents: [
    {
      id: 'ev-1',
      runId: 'run-walk-e11',
      eventType: 'run.pr_opened',
      payload: { prNumber: 120, prUrl: 'https://github.com/vaishcodescape/adamant/pull/120' },
      actorUserId: null,
      createdAt: '2026-11-30T10:04:30.000Z',
    },
  ],
  triage: {
    id: 'tr-walk',
    category: 'security_cwe_22',
    reasonCode: 'PATH_TRAVERSAL',
    filePath: 'src/files.ts',
    lineNumber: 18,
    parsedError: 'Unconstrained path join allows escaping root directory',
    failingTests: ['blocks traversal paths'],
    createdAt: '2026-11-30T10:00:20.000Z',
  },
  sandboxResults: [
    {
      attempt: 0,
      verdict: 'fail',
      durationMs: 650,
      createdAt: '2026-11-30T10:00:40.000Z',
      commands: ['pnpm test'],
      exitCode: 1,
    },
    {
      attempt: 2,
      verdict: 'pass',
      durationMs: 1120,
      createdAt: '2026-11-30T10:03:45.000Z',
      candidateHash: 'aaaabbbb11112222',
      commands: ['pnpm test', 'pnpm lint'],
      exitCode: 0,
      artifactRef: 'logs/walkthrough-attempt-2.log',
    },
  ],
  patchAttempts: [
    {
      id: 'pa-w1',
      attemptNumber: 1,
      candidateHash: '0000111122223333',
      outcome: 'failed',
      failureReason: 'Rejected by patch policy: modified vitest.config.ts',
      startedAt: '2026-11-30T10:01:00.000Z',
      finishedAt: '2026-11-30T10:01:20.000Z',
      createdAt: '2026-11-30T10:01:00.000Z',
    },
    {
      id: 'pa-w2',
      attemptNumber: 2,
      candidateHash: 'aaaabbbb11112222',
      outcome: 'passed',
      failureReason: null,
      startedAt: '2026-11-30T10:02:00.000Z',
      finishedAt: '2026-11-30T10:03:45.000Z',
      createdAt: '2026-11-30T10:02:00.000Z',
    },
  ],
  prPublication: {
    number: 120,
    url: 'https://github.com/vaishcodescape/adamant/pull/120',
    headSha: 'cafe88889999',
    body: '## Summary\nFixes path traversal safely.',
  },
  latestPatch: {
    diff: [
      'diff --git a/src/files.ts b/src/files.ts',
      '--- a/src/files.ts',
      '+++ b/src/files.ts',
      '@@ -18 +18,2 @@',
      '-return path.join(root, input)',
      '+const resolved = path.resolve(root, input)',
      '+return resolved',
    ].join('\n'),
    files: [{ path: 'src/files.ts', additions: 2, deletions: 1 }],
    truncated: false,
  },
  observability: {
    correlationId: 'corr-walk-e11',
    timeline: [],
    leaseEvents: [],
    validation: {
      stages: ['repro', 'unit', 'lint'],
      total: 15,
      passed: 14,
      failed: 0,
      skipped: 1,
      durationMs: 1120,
      environment: 'docker-sandbox',
      completeness: 'partial',
      failureSummary: null,
    },
    gitPublication: {
      branch: 'adamant/run-walk-e11',
      patchApplied: true,
      commitCreated: true,
      pushedHeadSha: 'cafe88889999',
      remoteReconciled: true,
      prNumber: 120,
      prUrl: 'https://github.com/vaishcodescape/adamant/pull/120',
      operations: ['commit', 'push', 'pr'],
      failures: [],
    },
    failureClassification: null,
    modelRetries: 0,
    modelFailureClass: null,
  },
}

async function assertNoWcagViolations(container: HTMLElement): Promise<void> {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
    rules: {
      'color-contrast': { enabled: false },
    },
  })
  expect(
    results.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
  ).toEqual([])
}

describe('GUI: E11 US-08 Automated 7-Stage Reviewer Walkthrough & WCAG Accessibility', () => {
  it('completes full 7-stage walkthrough from packet -> diff -> validation -> attempts -> limitations -> controlled HITL', async () => {
    const user = userEvent.setup()
    const hitlDecision = vi.fn(async () => ({
      decisionId: 'hd-walk-1',
      action: 'request_changes' as const,
      runId: 'run-walk-e11',
    }))

    renderWithProviders(<HealSurface runId="run-walk-e11" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        listRepositories: vi.fn(async () => [
          { id: 'repo-1', owner: 'vaishcodescape', name: 'adamant', defaultBranch: 'main' },
        ]),
        getRun: vi.fn(async () => sampleWalkthroughDetail),
        hitlDecision,
      },
    })

    await screen.findByTestId('heal-supervision-panel')

    // Stage 1, 5, 6: Open Pull Request review packet and check failure + security + limitations.
    act(() => {
      useHealViewStore.getState().openPane('run-walk-e11', 'pull-request', null)
    })
    const packetEl = await screen.findByTestId('heal-review-packet')
    expect(within(packetEl).getByText(/Baseline failure reproduced/i)).toBeInTheDocument()
    expect(within(packetEl).getByText(/Mandatory human review gate/i)).toBeInTheDocument()

    // Stage 2: Jump directly to patch diff from the packet button.
    await user.click(within(packetEl).getByRole('button', { name: /Inspect patch diff/i }))
    const changesSummary = await screen.findByTestId('heal-changes-summary')
    expect(within(changesSummary).getByText(/Protected paths: None touched/i)).toBeInTheDocument()

    // Stage 3 & 4: Open Validation & Attempts pane via pane store (or rail/tab) and inspect counts + progression.
    act(() => {
      useHealViewStore.getState().openPane('run-walk-e11', 'sandbox', null)
    })
    const validationBox = await screen.findByTestId('heal-validation-detail')
    expect(within(validationBox).getByText(/Passed: 14/i)).toBeInTheDocument()
    expect(within(validationBox).getByText(/Skipped: 1/i)).toBeInTheDocument()
    expect(within(validationBox).getByText('repro -> unit -> lint')).toBeInTheDocument()

    const attemptBox = screen.getByTestId('heal-attempt-history')
    expect(within(attemptBox).getByText(/Attempt progression \(3\)/i)).toBeInTheDocument()
    expect(
      within(attemptBox).getByText(/Rejected by patch policy: modified vitest.config.ts/i),
    ).toBeInTheDocument()

    // Stage 7: Inspect Approve warning modal, cancel instead of risky blind approval, then Request changes.
    await user.click(screen.getByRole('button', { name: 'Approve & Merge' }))
    const confirmDialog = await screen.findByTestId('confirm-destructive-dialog')
    expect(within(confirmDialog).getByTestId('hitl-approve-warnings')).toHaveTextContent(
      /Untested or unverified candidate/i,
    )
    await user.click(within(confirmDialog).getByRole('button', { name: 'Cancel' }))
    expect(hitlDecision).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Request changes' }))
    const reasonBox = await screen.findByRole('textbox', { name: /Feedback reason/i })
    await user.type(reasonBox, 'Needs manual exploit oracle run before approval.')
    await user.click(screen.getByRole('button', { name: 'Submit feedback' }))

    await waitFor(() => {
      expect(hitlDecision).toHaveBeenCalledWith('run-walk-e11', {
        action: 'request_changes',
        reason: 'Needs manual exploit oracle run before approval.',
        expectedVersion: 3,
      })
    })
  })

  it('passes WCAG 2.1 Level A/AA accessibility checks across populated E11 reviewer surfaces', async () => {
    const packet = buildReviewPacket(sampleWalkthroughDetail, {
      owner: 'vaishcodescape',
      name: 'adamant',
    })

    const prView = renderWithProviders(
      <HealPullRequestPane
        publication={sampleWalkthroughDetail.prPublication}
        status={sampleWalkthroughDetail.run.status}
        repository={{ owner: 'vaishcodescape', name: 'adamant' }}
        branch={sampleWalkthroughDetail.run.targetBranch}
        packet={packet}
        onOpenPane={vi.fn()}
      />,
    )
    await screen.findByTestId('heal-review-packet')
    await assertNoWcagViolations(prView.container)

    const changesView = renderWithProviders(
      <HealChangesPane runId="run-walk-e11" patch={sampleWalkthroughDetail.latestPatch} />,
    )
    await screen.findByTestId('heal-changes-summary')
    await assertNoWcagViolations(changesView.container)

    const sandboxView = renderWithProviders(
      <HealSandboxPane
        results={sampleWalkthroughDetail.sandboxResults}
        triage={sampleWalkthroughDetail.triage}
        patchAttempts={sampleWalkthroughDetail.patchAttempts}
        hitlDecisions={sampleWalkthroughDetail.hitlDecisions}
        evidenceSummary={sampleWalkthroughDetail.evidenceSummary}
        validation={packet.validationResults}
        correlatedAttempts={packet.candidateAttempts}
        recoveryCount={packet.reviewStatus.recoveryCount}
        limitations={packet.limitations}
      />,
    )
    await screen.findByTestId('heal-attempt-history')
    await assertNoWcagViolations(sandboxView.container)
  })
})
