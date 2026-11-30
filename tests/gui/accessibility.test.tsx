import { waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it } from 'vitest'
import { AuthLandingPage } from '@/components/auth/auth-landing-page'
import { HomeComposer } from '@/components/home/composer/home-composer'
import { SettingsSurface } from '@/components/settings/settings-surface'
import { renderWithProviders } from './test-utils'

async function assertNoWcagViolations(container: HTMLElement): Promise<void> {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
    rules: {
      // jsdom does not evaluate resolved CSS variable stylesheets for visual contrast ratios
      'color-contrast': { enabled: false },
    },
  })
  expect(
    results.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
  ).toEqual([])
}

describe('NFR Accessibility: WCAG 2.1 Level A/AA checks on core surfaces', () => {
  it('AuthLandingPage has zero structural WCAG 2.1 AA violations', async () => {
    const { container } = renderWithProviders(<AuthLandingPage />)
    await waitFor(() => {
      expect(container.querySelector('[data-testid="signin-button"]')).toBeInTheDocument()
    })
    await assertNoWcagViolations(container)
  })

  it('HomeComposer has zero structural WCAG 2.1 AA violations', async () => {
    const { container } = renderWithProviders(<HomeComposer workspaceSlot={null} active={true} />)
    await waitFor(() => {
      expect(container.querySelector('[data-testid="home-composer"]')).toBeInTheDocument()
    })
    await assertNoWcagViolations(container)
  })

  it('SettingsSurface has zero structural WCAG 2.1 AA violations', async () => {
    const { container } = renderWithProviders(<SettingsSurface section="general" />)
    await waitFor(() => {
      expect(container.querySelector('[data-settings-touch-scope]')).toBeInTheDocument()
    })
    await assertNoWcagViolations(container)
  })
})
