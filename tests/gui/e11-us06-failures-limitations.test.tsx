import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { type ApiRunDetail } from '@adamant/desktop-contract'
import { HealSurface } from '@/components/heals/heal-surface'
import { HealSandboxPane } from '@/components/heals/panes/sandbox-pane'
import { buildReviewPacket } from '@/lib/heals/review-packet'
import { renderWithProviders } from './test-utils'

const signedInUser = {
  state: 'signed-in' as const,
  apiUrl: 'http://localhost:8787',
  user: {
    id: 'u1',
    username: 'github_madhav',
    name: 'Madhav',
    email: null,
    providers: ['github'],
  },
}

describe('GUI: E11 US-06 Failure and Limitation Presentation', () => {
  it('surfaces report_only unsupported outcome, uncertain failure classification, and partial skips cleanly on HealSurface', async () => {
    const detail: ApiRunDetail = {
      run: {
        id: 'run-report-only-1',
        repositoryId: 'repo-1',
        sourceSha: 'cafe000011112222',
        targetBranch: 'adamant/run-report-only-1',
        status: 'report_only',
        kind: 'ci',
        version: 1,
        createdAt: '2026-11-30T10:00:00.000Z',
        updatedAt: '2026-11-30T10:01:00.000Z',
      },
      auditEvents: [],
      sandboxResults: [],
      prPublication: null,
      latestPatch: null,
      observability: {
        correlationId: 'corr-report-only',
        timeline: [],
        leaseEvents: [],
        validation: {
          stages: ['repro'],
          total: 5,
          passed: 2,
          failed: 1,
          skipped: 2,
          durationMs: 300,
          environment: 'node-24',
          completeness: 'partial',
          failureSummary: 'Unsupported Python/pytest toolchain detected',
        },
        gitPublication: {
          branch: null,
          patchApplied: false,
          commitCreated: false,
          pushedHeadSha: null,
          remoteReconciled: false,
          prNumber: null,
          prUrl: null,
          operations: [],
          failures: [],
        },
        failureClassification: {
          category: 'unclassified',
          confidence: 'low',
          uncertain: true,
          summary: 'Insufficient structured failure signal to classify root cause reliably.',
          evidenceSources: [],
        },
        modelRetries: 0,
        modelFailureClass: null,
      },
    }

    renderWithProviders(<HealSurface runId="run-report-only-1" />, {
      bridge: {
        getAuthStatus: vi.fn(async () => signedInUser),
        listRepositories: vi.fn(async () => [
          {
            id: 'repo-1',
            owner: 'vaishcodescape',
            name: 'adamant',
            defaultBranch: 'main',
          },
        ]),
        getRun: vi.fn(async () => detail),
      },
    })

    const banner = await screen.findByTestId('heal-limitations-banner')
    const box = within(banner)
    expect(box.getByText(/Unsupported \/ Report-only outcome/i)).toBeInTheDocument()
    expect(box.getByText(/Validation completeness: Partial/i)).toBeInTheDocument()
    expect(box.getByText(/2 skipped test\(s\) reported/i)).toBeInTheDocument()
    expect(box.getByText(/Failure class uncertain \(unclassified\)/i)).toBeInTheDocument()
  })

  it('surfaces critical untested candidate and unavailable cost in HealSandboxPane', async () => {
    const detail: ApiRunDetail = {
      run: {
        id: 'run-failed-1',
        repositoryId: 'repo-1',
        sourceSha: 'deadbeef99998888',
        targetBranch: 'adamant/run-failed-1',
        status: 'failed',
        kind: 'security',
        version: 2,
        hasUntestedCandidate: true,
        failureReason: 'Sandbox crashed before oracle finished',
        createdAt: '2026-11-30T10:00:00.000Z',
        updatedAt: '2026-11-30T10:02:00.000Z',
      },
      auditEvents: [],
      sandboxResults: [],
      prPublication: null,
      latestPatch: null,
    }

    const packet = buildReviewPacket(detail, null)
    renderWithProviders(
      <HealSandboxPane
        results={detail.sandboxResults}
        limitations={packet.limitations}
        validation={packet.validationResults}
      />,
    )

    const banner = await screen.findByTestId('heal-limitations-banner')
    expect(banner).toHaveAttribute('role', 'alert')
    expect(within(banner).getByText(/Untested or unverified candidate/i)).toBeInTheDocument()
    expect(within(banner).getByText(/Outcome: Failed/i)).toBeInTheDocument()
    expect(within(banner).getByText(/Model cost: Unavailable/i)).toBeInTheDocument()
  })
})
