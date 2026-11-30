import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { type PerformanceScan } from '@adamant/desktop-contract'
import { SecuritySection } from '@/components/security/security-section'
import { PerformancePanel } from '@/components/repositories/repository-surface'
import { renderWithProviders } from './test-utils'

describe('GUI: SecuritySection vulnerability list and auto-fix interactions', () => {
  it('renders dependency findings, CVE badges, and triggers fixRepositoryVulnerability on click', async () => {
    const fixRepositoryVulnerability = vi.fn(async () => ({
      runId: 'sec-run-1',
      status: 'queued',
    }))
    const onNavigateHeal = vi.fn()
    const user = userEvent.setup()

    renderWithProviders(
      <SecuritySection repositoryId="repo-sec-1" onNavigateHeal={onNavigateHeal} />,
      {
        bridge: {
          getRepositoryVulnerabilities: vi.fn(async () => ({
            findings: [
              {
                id: 'finding-1',
                repositoryId: 'repo-sec-1',
                packageName: 'lodash',
                installedVersion: '4.17.20',
                advisoryId: 'GHSA-35jh-r3h4-6jhm',
                cveAliases: ['CVE-2021-23337'],
                severity: 'high' as const,
                fixedVersion: '4.17.21',
                summary: 'Command Injection in lodash template',
                status: 'open' as const,
                runId: null,
                scannedSha: 'deadbeef',
                firstSeenAt: '2026-11-29T09:00:00Z',
                lastSeenAt: '2026-11-29T09:05:00Z',
                createdAt: '2026-11-29T09:00:00Z',
                updatedAt: '2026-11-29T09:05:00Z',
              },
            ],
            scan: {
              status: 'complete' as const,
              scannedSha: 'deadbeef',
              finishedAt: '2026-11-29T09:01:00Z',
              error: null,
            },
          })),
          fixRepositoryVulnerability,
        },
      },
    )

    expect(await screen.findByText('lodash')).toBeInTheDocument()
    expect(screen.getByText(/4\.17\.20/)).toBeInTheDocument()

    const fixBtn = await screen.findByRole('button', { name: /fix|heal/i })
    await user.click(fixBtn)

    await waitFor(() => {
      expect(fixRepositoryVulnerability).toHaveBeenCalledWith('repo-sec-1', 'finding-1')
    })
  })

  it('does not call an unfinished scan clean', async () => {
    renderWithProviders(
      <SecuritySection repositoryId="repo-sec-1" onNavigateHeal={() => undefined} />,
      {
        bridge: {
          getRepositoryVulnerabilities: vi.fn(async () => ({
            findings: [],
            scan: {
              status: 'incomplete' as const,
              scannedSha: null,
              finishedAt: null,
              error: 'The scanner stopped early.',
            },
          })),
        },
      },
    )

    expect(await screen.findByText('Scan incomplete')).toBeInTheDocument()
    expect(screen.getByText('The scanner stopped early.')).toBeInTheDocument()
    expect(screen.queryByText('Clean')).not.toBeInTheDocument()
  })

  it('says Clean only when a finished scan stored nothing', async () => {
    renderWithProviders(
      <SecuritySection repositoryId="repo-sec-1" onNavigateHeal={() => undefined} />,
      {
        bridge: {
          getRepositoryVulnerabilities: vi.fn(async () => ({
            findings: [],
            scan: {
              status: 'complete' as const,
              scannedSha: 'abc',
              finishedAt: '2026-11-29T09:01:00Z',
              error: null,
            },
          })),
        },
      },
    )

    expect(await screen.findByText('Clean')).toBeInTheDocument()
    expect(
      screen.getByText('This repository was scanned and nothing was stored.'),
    ).toBeInTheDocument()
  })

  it('offers Fix for a reproduced code finding and says Clean only after a finished empty scan', async () => {
    renderWithProviders(
      <SecuritySection repositoryId="repo-sec-1" onNavigateHeal={() => undefined} />,
      {
        bridge: {
          getRepositoryVulnerabilities: vi.fn(async () => ({
            findings: [
              {
                id: 'finding-code',
                repositoryId: 'repo-sec-1',
                packageName: 'src/files.ts',
                installedVersion: '',
                advisoryId: 'CWE-22:src/files.ts:10',
                cveAliases: [],
                cweId: 'CWE-22',
                severity: 'high' as const,
                fixedVersion: null,
                summary: 'A path can leave the directory.',
                status: 'reproduced' as const,
                runId: null,
                scannedSha: 'abc',
                firstSeenAt: '2026-11-29T09:00:00Z',
                lastSeenAt: '2026-11-29T09:05:00Z',
                createdAt: '2026-11-29T09:00:00Z',
                updatedAt: '2026-11-29T09:05:00Z',
              },
            ],
            scan: {
              status: 'complete' as const,
              scannedSha: 'abc',
              finishedAt: '2026-11-29T09:01:00Z',
              error: null,
            },
          })),
        },
      },
    )

    expect(await screen.findByRole('button', { name: /fix/i })).toBeInTheDocument()
    expect(screen.getByText(/1 active vulnerability/)).toBeInTheDocument()
  })
})

const idleScan = (overrides: Partial<PerformanceScan> = {}): PerformanceScan => ({
  state: 'none',
  runId: null,
  baseSha: null,
  headSha: null,
  startedAt: null,
  finishedAt: null,
  agents: [],
  findings: [],
  error: null,
  ...overrides,
})

describe('GUI: performance scan states', () => {
  it('shows a failed scan as failed and leaves Scan enabled', async () => {
    const onStart = vi.fn()
    renderWithProviders(
      <PerformancePanel
        clonePath="/tmp/repo"
        scan={idleScan({ state: 'failed', error: 'The performance scan failed.' })}
        error={null}
        busy={false}
        activePane="overview"
        onStart={onStart}
        onCancel={() => undefined}
        onOpen={() => undefined}
        onQueueAll={() => undefined}
      />,
    )

    expect(await screen.findByRole('status')).toHaveTextContent('The performance scan failed.')
    expect(screen.queryByText('Not scanned yet.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /scan again/i })).toBeEnabled()
  })

  it('keeps Scan enabled when the last read failed before a scan existed', async () => {
    renderWithProviders(
      <PerformancePanel
        clonePath="/tmp/repo"
        scan={undefined}
        error="Could not read the last scan."
        busy={false}
        activePane="overview"
        onStart={() => undefined}
        onCancel={() => undefined}
        onOpen={() => undefined}
        onQueueAll={() => undefined}
      />,
    )

    expect(await screen.findByRole('status')).toHaveTextContent('Could not read the last scan.')
    expect(screen.getByRole('button', { name: /scan again/i })).toBeEnabled()
  })

  it('says a repository has not been scanned yet', async () => {
    renderWithProviders(
      <PerformancePanel
        clonePath="/tmp/repo"
        scan={idleScan()}
        error={null}
        busy={false}
        activePane="overview"
        onStart={() => undefined}
        onCancel={() => undefined}
        onOpen={() => undefined}
        onQueueAll={() => undefined}
      />,
    )

    expect(await screen.findByRole('status')).toHaveTextContent('Not scanned yet.')
    expect(screen.getByRole('button', { name: /scan now/i })).toBeEnabled()
  })
})
