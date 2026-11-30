import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { type ApiRunDetail } from '@adamant/desktop-contract'
import { HealPullRequestPane } from '@/components/heals/panes/pull-request-pane'
import { buildReviewPacket } from '@/lib/heals/review-packet'
import { renderWithProviders } from './test-utils'

function makeDetail(overrides: Partial<ApiRunDetail> = {}): ApiRunDetail {
  return {
    run: {
      id: 'run-us02',
      repositoryId: 'repo-1',
      sourceSha: 'deadbeef1234567890',
      targetBranch: 'adamant/run-us02',
      status: 'awaiting_hitl',
      kind: 'ci',
      version: 2,
      createdAt: '2026-11-30T10:00:00.000Z',
      updatedAt: '2026-11-30T10:03:00.000Z',
    },
    auditEvents: [],
    sandboxResults: [
      {
        attempt: 0,
        verdict: 'fail',
        durationMs: 900,
        createdAt: '2026-11-30T10:00:20.000Z',
        commands: ['npm test'],
        exitCode: 1,
      },
      {
        attempt: 1,
        verdict: 'pass',
        durationMs: 1100,
        createdAt: '2026-11-30T10:02:00.000Z',
        commands: ['npm test'],
        exitCode: 0,
      },
    ],
    prPublication: {
      number: 77,
      url: 'https://github.com/vaishcodescape/adamant/pull/77',
      headSha: 'abc1234',
      body: '## Summary\nFixes edge case',
    },
    latestPatch: {
      diff: 'diff --git a/src/a.ts b/src/a.ts',
      files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
      truncated: false,
    },
    ...overrides,
  }
}

describe('GUI: E11 US-02 Repair Evidence Presentation', () => {
  it('displays clear provenance, incomplete validation status, visible skips/failures, and pane navigation buttons', async () => {
    const user = userEvent.setup()
    const onOpenPane = vi.fn()
    const detail = makeDetail({
      run: {
        ...makeDetail().run,
        execution: 'local',
      },
      observability: {
        correlationId: 'corr-us02',
        timeline: [],
        leaseEvents: [],
        validation: {
          stages: ['unit', 'lint'],
          total: 12,
          passed: 9,
          failed: 1,
          skipped: 2,
          durationMs: 1850,
          environment: 'local-node',
          completeness: 'partial',
          failureSummary: '1 assertion still failed under strict mode',
        },
        gitPublication: {
          branch: 'adamant/run-us02',
          patchApplied: true,
          commitCreated: true,
          pushedHeadSha: 'abc1234',
          remoteReconciled: true,
          prNumber: 77,
          prUrl: 'https://github.com/vaishcodescape/adamant/pull/77',
          operations: [],
          failures: [],
        },
        failureClassification: null,
        modelRetries: 0,
        modelFailureClass: null,
      },
    })

    const packet = buildReviewPacket(detail, { owner: 'vaishcodescape', name: 'adamant' })
    renderWithProviders(
      <HealPullRequestPane
        publication={detail.prPublication}
        status={detail.run.status}
        repository={{ owner: 'vaishcodescape', name: 'adamant' }}
        branch={detail.run.targetBranch}
        packet={packet}
        onOpenPane={onOpenPane}
      />,
    )

    expect(await screen.findByTestId('heal-review-packet')).toBeInTheDocument()
    expect(screen.getByText(/Source: Local Workstation/i)).toBeInTheDocument()
    const strip = within(screen.getByTestId('heal-validation-counts-strip'))
    expect(strip.getByText(/Completeness: Partial/i)).toBeInTheDocument()
    expect(strip.getByText(/Passed: 9/i)).toBeInTheDocument()
    expect(strip.getByText(/Failed: 1/i)).toBeInTheDocument()
    expect(strip.getByText(/Skipped: 2/i)).toBeInTheDocument()
    expect(screen.getByText(/^Cost: Unavailable$/i)).toBeInTheDocument()
    expect(screen.getByTestId('heal-limitations-banner')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Inspect patch diff/i }))
    expect(onOpenPane).toHaveBeenCalledWith('changes', null)
    await user.click(screen.getByRole('button', { name: /Inspect validation & attempts/i }))
    expect(onOpenPane).toHaveBeenCalledWith('sandbox', null)
  })

  it('labels missing sandbox counts honestly even when PR publication is null', async () => {
    const detail = makeDetail({
      sandboxResults: [],
      prPublication: null,
      latestPatch: null,
    })
    const packet = buildReviewPacket(detail, null)
    renderWithProviders(
      <HealPullRequestPane
        publication={null}
        status={detail.run.status}
        repository={null}
        branch={detail.run.targetBranch}
        packet={packet}
      />,
    )

    expect(await screen.findByText(/Source: Unrecorded/i)).toBeInTheDocument()
    const strip = within(screen.getByTestId('heal-validation-counts-strip'))
    expect(strip.getByText(/Completeness: Unknown/i)).toBeInTheDocument()
    expect(strip.getByText(/Test counts not recorded/i)).toBeInTheDocument()
  })
})
