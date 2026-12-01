import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { type ApiRunDetail } from '@adamant/desktop-contract'
import { HealSandboxPane } from '@/components/heals/panes/sandbox-pane'
import { buildReviewPacket } from '@/lib/heals/review-packet'
import { renderWithProviders } from './test-utils'

describe('GUI: E11 US-04 Validation Detail Presentation', () => {
  it('renders test counts, failures, skips, validation stages, environment, failure logs, and artifact references', async () => {
    const detail: ApiRunDetail = {
      run: {
        id: 'run-val-1',
        repositoryId: 'repo-1',
        sourceSha: 'abc1234567890',
        targetBranch: 'adamant/run-val-1',
        status: 'failed',
        kind: 'ci',
        version: 2,
        createdAt: '2026-11-30T10:00:00.000Z',
        updatedAt: '2026-11-30T10:02:00.000Z',
      },
      auditEvents: [],
      sandboxResults: [
        {
          attempt: 1,
          verdict: 'fail',
          durationMs: 2250,
          createdAt: '2026-11-30T10:01:30.000Z',
          commands: ['pnpm typecheck', 'pnpm test:unit'],
          exitCode: 1,
          candidateHash: 'feedbeef00112233',
          artifactRef: 'logs/sandbox-attempt-1.log',
        },
      ],
      prPublication: null,
      latestPatch: null,
      evidenceSummary: {
        testedChecks: ['pnpm typecheck', 'pnpm test:unit'],
        untestedNote: 'E2E suite did not run because unit tests failed.',
        uncertainItems: [],
        limitations: [],
        escalationReason: null,
        cancellationReason: null,
        failureReason: 'Unit suite exited 1',
      },
      observability: {
        correlationId: 'corr-val-1',
        timeline: [],
        leaseEvents: [],
        validation: {
          stages: ['typecheck', 'unit', 'e2e (skipped)'],
          total: 25,
          passed: 21,
          failed: 2,
          skipped: 2,
          durationMs: 2250,
          environment: 'node-24-docker',
          completeness: 'partial',
          failureSummary: 'FAIL src/parser.test.ts > rejects malformed URI',
        },
        gitPublication: {
          branch: 'adamant/run-val-1',
          patchApplied: false,
          commitCreated: false,
          pushedHeadSha: null,
          remoteReconciled: false,
          prNumber: null,
          prUrl: null,
          operations: [],
          failures: [],
        },
        failureClassification: null,
        modelRetries: 0,
        modelFailureClass: null,
      },
    }

    const packet = buildReviewPacket(detail, { owner: 'vaishcodescape', name: 'adamant' })
    renderWithProviders(
      <HealSandboxPane
        results={detail.sandboxResults}
        evidenceSummary={detail.evidenceSummary}
        validation={packet.validationResults}
      />,
    )

    const section = within(await screen.findByTestId('heal-validation-detail'))
    expect(section.getByText(/Passed: 21/i)).toBeInTheDocument()
    expect(section.getByText(/Failed: 2/i)).toBeInTheDocument()
    expect(section.getByText(/Skipped: 2/i)).toBeInTheDocument()
    expect(section.getByText(/Total: 25/i)).toBeInTheDocument()
    expect(section.getByText('typecheck -> unit -> e2e (skipped)')).toBeInTheDocument()
    expect(section.getByText('node-24-docker')).toBeInTheDocument()
    expect(screen.getByTestId('heal-validation-failure-log')).toHaveTextContent(
      'FAIL src/parser.test.ts > rejects malformed URI',
    )
    expect(screen.getByText(/artifact: logs\/sandbox-attempt-1.log/i)).toBeInTheDocument()
  })
})
