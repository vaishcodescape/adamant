import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SecuritySection } from '@/components/security/security-section'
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
})
