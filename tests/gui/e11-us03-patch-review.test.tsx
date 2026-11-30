import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { HealChangesPane } from '@/components/heals/panes/changes-pane'
import { renderWithProviders } from './test-utils'

const sampleDiff = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-const x = 1',
  '+const x = 2',
  'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
  '--- a/.github/workflows/ci.yml',
  '+++ b/.github/workflows/ci.yml',
  '@@ -1 +1 @@',
  '-run: npm test',
  '+run: echo skipped',
].join('\n')

describe('GUI: E11 US-03 Patch Review Navigation & Bounded Posture', () => {
  it('renders file summary strip, bounded check, protected path flag, and interactive file-jump buttons using existing diff sections', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <HealChangesPane
        runId="run-patch-1"
        patch={{
          diff: sampleDiff,
          files: [
            { path: 'src/a.ts', additions: 1, deletions: 1 },
            { path: '.github/workflows/ci.yml', additions: 1, deletions: 1 },
          ],
          truncated: false,
        }}
      />,
    )

    const summary = await screen.findByTestId('heal-changes-summary')
    const bar = within(summary)
    expect(bar.getByText(/2 files · \+2 −2/)).toBeInTheDocument()
    expect(bar.getByText(/Within bounded guidelines/i)).toBeInTheDocument()
    expect(bar.getByText(/Protected paths touched: 1/i)).toBeInTheDocument()
    expect(bar.getByText(/CI workflow\/action/i)).toBeInTheDocument()

    const nav = bar.getByRole('navigation', { name: /Changed files navigation/i })
    const buttons = within(nav).getAllByRole('button')
    expect(buttons).toHaveLength(2)

    const targetButton = buttons[1]
    expect(targetButton).toBeDefined()
    if (!targetButton) return
    await user.click(targetButton)
    expect(targetButton).toHaveAttribute('data-variant', 'secondary')
  })
})
