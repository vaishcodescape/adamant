import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { type ApiRunDetail } from '@adamant/desktop-contract'
import { HealSandboxPane } from '@/components/heals/panes/sandbox-pane'
import { buildReviewPacket } from '@/lib/heals/review-packet'
import { renderWithProviders } from './test-utils'

describe('GUI: E11 US-05 Candidate Attempt History Presentation', () => {
  it('renders chronological correlated baseline and candidate attempts with policy rejections and recovery counts', async () => {
    const detail: ApiRunDetail = {
      run: {
        id: 'run-attempts-1',
        repositoryId: 'repo-1',
        sourceSha: 'deadbeef1234',
        targetBranch: 'adamant/run-attempts-1',
        status: 'awaiting_hitl',
        kind: 'ci',
        version: 4,
        recoveryCount: 1,
        createdAt: '2026-11-30T10:00:00.000Z',
        updatedAt: '2026-11-30T10:05:00.000Z',
      },
      auditEvents: [],
      sandboxResults: [
        {
          attempt: 0,
          verdict: 'fail',
          durationMs: 700,
          createdAt: '2026-11-30T10:00:20.000Z',
          commands: ['npm test'],
          exitCode: 1,
        },
        {
          attempt: 2,
          verdict: 'pass',
          durationMs: 950,
          createdAt: '2026-11-30T10:03:45.000Z',
          candidateHash: '2222bbbbccccdddd',
          commands: ['npm test'],
          exitCode: 0,
        },
      ],
      patchAttempts: [
        {
          id: 'pa-1',
          attemptNumber: 1,
          candidateHash: '1111aaaa0000bbbb',
          outcome: 'failed',
          failureReason: 'Blocked by bounded patch policy: modified test file',
          startedAt: '2026-11-30T10:01:00.000Z',
          finishedAt: '2026-11-30T10:01:10.000Z',
          createdAt: '2026-11-30T10:01:00.000Z',
        },
        {
          id: 'pa-2',
          attemptNumber: 2,
          candidateHash: '2222bbbbccccdddd',
          outcome: 'passed',
          failureReason: null,
          startedAt: '2026-11-30T10:02:10.000Z',
          finishedAt: '2026-11-30T10:03:45.000Z',
          createdAt: '2026-11-30T10:02:10.000Z',
        },
      ],
      prPublication: null,
      latestPatch: null,
    }

    const packet = buildReviewPacket(detail, { owner: 'vaishcodescape', name: 'adamant' })
    renderWithProviders(
      <HealSandboxPane
        results={detail.sandboxResults}
        patchAttempts={detail.patchAttempts}
        correlatedAttempts={packet.candidateAttempts}
        recoveryCount={packet.reviewStatus.recoveryCount}
      />,
    )

    const history = within(await screen.findByTestId('heal-attempt-history'))
    expect(history.getByText(/Attempt progression \(3\)/i)).toBeInTheDocument()
    expect(history.getByText(/Worker lease recoveries: 1/i)).toBeInTheDocument()

    const items = history.getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveAttribute('data-attempt', '0')
    expect(items[1]).toHaveAttribute('data-attempt', '1')
    expect(items[1]).toHaveTextContent(/Blocked by bounded patch policy: modified test file/)
    expect(items[2]).toHaveAttribute('data-attempt', '2')
  })
})
