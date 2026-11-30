import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HealSurface } from '@/components/heals/heal-surface'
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

describe('GUI: E8 US-09 Operational Observability Panel', () => {
  it('renders trace correlation, uncertain failure classification, partial validation completeness, lease & git status, and recorded-vs-inferred timeline cleanly', async () => {
    renderWithProviders(<HealSurface runId="run-obs-1" />, {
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
        getRun: vi.fn(async () => ({
          run: {
            id: 'run-obs-1',
            repositoryId: 'repo-1',
            sourceSha: 'deadbeef1234567890',
            targetBranch: 'adamant/run-obs-1',
            status: 'failed' as const,
            version: 2,
            createdAt: '2026-11-30T10:00:00.000Z',
            updatedAt: '2026-11-30T10:05:00.000Z',
            recoveryCount: 1,
            workerState: 'expired' as const,
            failureReason: 'Validation timed out during full check',
          },
          auditEvents: [],
          sandboxResults: [],
          prPublication: null,
          latestPatch: null,
          usage: {
            models: [],
            totals: {
              requests: 1,
              inputTokens: 1200,
              cachedTokens: 0,
              outputTokens: 300,
              reasoningTokens: 0,
              durationMs: 2500,
            },
            tools: { totalCalls: 0, failedCalls: 0, byTool: [] },
            cost: {
              status: 'unavailable' as const,
              currency: null,
              amountUsd: null,
              methodology: 'No pricing table configured.',
            },
          },
          observability: {
            correlationId: 'corr-ui-obs-42',
            timeline: [
              {
                id: 'ev-1',
                occurredAt: '2026-11-30T10:00:00.000Z',
                sequence: 0,
                stage: 'intake' as const,
                canonicalType: 'incident.received' as const,
                rawType: 'run.queued',
                summary: 'incident.received (run.queued)',
                provenance: 'recorded_event' as const,
                correlationId: 'corr-ui-obs-42',
                attemptNumber: null,
                failureCategory: null,
              },
              {
                id: 'inferred:terminal:failed',
                occurredAt: '2026-11-30T10:05:00.000Z',
                sequence: 1,
                stage: 'failure' as const,
                canonicalType: 'run.failed' as const,
                rawType: 'inferred.failed',
                summary: 'Inferred failed state from run record',
                provenance: 'inferred_state' as const,
                correlationId: 'corr-ui-obs-42',
                attemptNumber: null,
                failureCategory: 'validation' as const,
              },
            ],
            leaseEvents: [
              {
                occurredAt: '2026-11-30T10:01:00.000Z',
                transition: 'reclaimed' as const,
                workerId: 'worker-beta',
                leaseGeneration: 2,
                recoveryCount: 1,
                detail: 'Reclaimed expired lease',
              },
            ],
            validation: {
              stages: ['install', 'test'],
              total: 10,
              passed: 8,
              failed: 1,
              skipped: 1,
              durationMs: 4200,
              environment: 'node:22-slim',
              completeness: 'partial' as const,
              failureSummary: 'Timeout running integration spec',
            },
            gitPublication: {
              branch: 'adamant/run-obs-1',
              patchApplied: true,
              commitCreated: false,
              pushedHeadSha: null,
              remoteReconciled: false,
              prNumber: null,
              prUrl: null,
              operations: ['patch_apply'],
              failures: [],
            },
            failureClassification: {
              category: 'validation' as const,
              confidence: 'medium' as const,
              uncertain: true,
              summary: 'Suite interrupted before completion.',
              evidenceSources: ['sandbox:verdict=timeout'],
            },
            modelRetries: 1,
            modelFailureClass: 'rate_limited',
          },
        })),
      },
    })

    await waitFor(() => {
      expect(screen.getByTestId('heal-observability-panel')).toBeInTheDocument()
      expect(screen.getByText('corr-ui-obs-42')).toBeInTheDocument()
      expect(screen.getByText(/Validation: Partial/)).toBeInTheDocument()
      expect(screen.getByText(/Failure: validation \(uncertain\)/)).toBeInTheDocument()
      expect(screen.getByText(/8 passed · 1 failed · 1 skipped \(10 total\)/)).toBeInTheDocument()
      expect(screen.getByText(/reclaimed \(worker-beta\) gen 2/)).toBeInTheDocument()
      expect(screen.getByText(/\[Recorded\]/)).toBeInTheDocument()
      expect(screen.getByText(/\[Inferred\]/)).toBeInTheDocument()
      expect(screen.getByText(/1 \(rate_limited\)/)).toBeInTheDocument()
      expect(screen.getAllByText(/Unavailable/i).length).toBeGreaterThan(0)
    })
  })
})
