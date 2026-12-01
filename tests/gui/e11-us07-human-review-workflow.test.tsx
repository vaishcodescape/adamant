import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { type ApiRunDetail } from '@adamant/desktop-contract'
import { HealSurface } from '@/components/heals/heal-surface'
import { renderWithProviders } from './test-utils'

const signedInUser = {
  state: 'signed-in' as const,
  apiUrl: 'http://localhost:8787',
  user: {
    id: 'u-reviewer',
    username: 'github_madhav',
    name: 'Madhav',
    email: null,
    providers: ['github'],
  },
}

function makeHitlDetail(overrides: Partial<ApiRunDetail> = {}): ApiRunDetail {
  return {
    run: {
      id: 'run-hitl-e11',
      repositoryId: 'repo-1',
      sourceSha: 'deadbeef1234567890',
      targetBranch: 'adamant/run-hitl-e11',
      status: 'awaiting_hitl',
      kind: 'security',
      version: 5,
      hasUntestedCandidate: true,
      createdAt: '2026-11-30T10:00:00.000Z',
      updatedAt: '2026-11-30T10:04:00.000Z',
    },
    auditEvents: [],
    sandboxResults: [
      {
        attempt: 1,
        verdict: 'pass',
        durationMs: 800,
        createdAt: '2026-11-30T10:03:00.000Z',
        commands: ['npm test'],
        exitCode: 0,
      },
    ],
    prPublication: {
      number: 91,
      url: 'https://github.com/vaishcodescape/adamant/pull/91',
      headSha: 'beef999111',
      body: '## Summary\nFixes CWE-22 issue',
    },
    latestPatch: {
      diff: 'diff --git a/src/routes.ts b/src/routes.ts',
      files: [{ path: 'src/routes.ts', additions: 4, deletions: 1 }],
      truncated: false,
    },
    hitlDecisions: [
      {
        id: 'hd-0',
        action: 'request_changes',
        reason: 'Verify symlink traversal guard first',
        decidedByUserId: 'reviewer-alice',
        decidedAt: '2026-11-30T10:02:00.000Z',
        runVersion: 4,
        candidateHash: null,
        baseSha: null,
      },
    ],
    ...overrides,
  }
}

describe('GUI: E11 US-07 Controlled Human Review Workflow', () => {
  it('requires explicit confirmation before approving, surfaces active warnings, and passes expectedVersion', async () => {
    const user = userEvent.setup()
    const hitlDecision = vi.fn(async () => ({
      decisionId: 'hd-1',
      action: 'approve' as const,
      runId: 'run-hitl-e11',
    }))

    renderWithProviders(<HealSurface runId="run-hitl-e11" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        listRepositories: vi.fn(async () => [
          { id: 'repo-1', owner: 'vaishcodescape', name: 'adamant', defaultBranch: 'main' },
        ]),
        getRun: vi.fn(async () => makeHitlDetail()),
        hitlDecision,
      },
    })

    const auditLine = await screen.findByTestId('heal-review-audit-summary')
    expect(auditLine).toHaveTextContent(/Latest HITL decision: request_changes by reviewer/i)
    expect(auditLine).toHaveTextContent(/Verify symlink traversal guard first/i)

    // Opening Approve dialog must NOT trigger hitlDecision silently.
    await user.click(screen.getByRole('button', { name: 'Approve & Merge' }))
    expect(hitlDecision).not.toHaveBeenCalled()

    const dialog = await screen.findByTestId('confirm-destructive-dialog')
    expect(within(dialog).getByTestId('hitl-approve-audit-context')).toHaveTextContent('PR #91')
    expect(within(dialog).getByTestId('hitl-approve-audit-context')).toHaveTextContent('Version v5')
    expect(within(dialog).getByTestId('hitl-approve-warnings')).toHaveTextContent(
      /Untested or unverified candidate/i,
    )

    // Confirming inside the modal executes the authorized HITL transition with optimistic version.
    await user.click(within(dialog).getByRole('button', { name: 'Approve & Merge' }))
    await waitFor(() => {
      expect(hitlDecision).toHaveBeenCalledTimes(1)
      expect(hitlDecision).toHaveBeenCalledWith('run-hitl-e11', {
        action: 'approve',
        expectedVersion: 5,
      })
    })
  })

  it('records request_changes reason and surfaces clear 409 optimistic version conflict guidance', async () => {
    const user = userEvent.setup()
    const hitlDecision = vi
      .fn()
      .mockResolvedValueOnce({
        decisionId: 'hd-2',
        action: 'request_changes' as const,
        runId: 'run-hitl-e11',
      })
      .mockRejectedValueOnce(new Error('409 Conflict: run version changed while you were working'))

    renderWithProviders(<HealSurface runId="run-hitl-e11" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        listRepositories: vi.fn(async () => [
          { id: 'repo-1', owner: 'vaishcodescape', name: 'adamant', defaultBranch: 'main' },
        ]),
        getRun: vi.fn(async () => makeHitlDetail()),
        hitlDecision,
      },
    })

    await user.click(await screen.findByRole('button', { name: 'Request changes' }))
    const input = await screen.findByRole('textbox', { name: /Feedback reason/i })
    await user.type(input, 'Please add regression test coverage.')
    await user.click(screen.getByRole('button', { name: 'Submit feedback' }))

    await waitFor(() => {
      expect(hitlDecision).toHaveBeenCalledWith('run-hitl-e11', {
        action: 'request_changes',
        reason: 'Please add regression test coverage.',
        expectedVersion: 5,
      })
    })
    expect(await screen.findByTestId('heal-control-status')).toHaveTextContent(
      /Requested changes recorded in the decision ledger/i,
    )

    // Attempt Abort against stale version triggers explicit refresh guidance.
    await user.click(screen.getByRole('button', { name: 'Abort' }))
    const dialog = await screen.findByTestId('confirm-destructive-dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Abort run' }))

    const err = await screen.findByTestId('heal-control-error')
    expect(err).toHaveTextContent(/Refreshing run state is required/i)
    expect(within(err).getByRole('button', { name: 'Refresh state' })).toBeInTheDocument()
  })
})
