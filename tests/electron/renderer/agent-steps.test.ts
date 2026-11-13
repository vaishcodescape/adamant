import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AgentStep } from '../../../packages/desktop-contract/src/index.ts'
import {
  formatElapsed,
  groupSteps,
  thoughtSummary,
  workingVerb,
} from '../../../apps/desktop/src/renderer/lib/composer/agent-steps.ts'

let sequence = 0
function step(
  kind: string,
  detail: string | null,
  outcome: AgentStep['outcome'] = 'ok',
): AgentStep {
  sequence += 1
  return { id: sequence, label: `${kind} ${detail ?? ''}`.trim(), kind, detail, outcome }
}

describe('agent step groups', () => {
  it('folds consecutive edits into one heading with a line per file', () => {
    const groups = groupSteps([
      step('read_file', 'src/a.ts'),
      step('edit_file', 'server/worker/sandbox-provider.ts'),
      step('edit_file', 'server/worker/sandbox-profile.ts'),
      step('edit_file', 'server/worker/providers.ts'),
      step('shell', 'pnpm test'),
    ])

    assert.deepEqual(
      groups.map((group) => [group.family, group.title, group.steps.length]),
      [
        ['read', 'Read a file', 1],
        ['edit', 'Edited 3 files', 3],
        ['run', 'Ran a command', 1],
      ],
    )
  })

  it('counts a file edited twice once, and names harness tools by family', () => {
    const [group] = groupSteps([
      step('edit_file', 'src/app.ts'),
      step('edit_file', 'src/app.ts'),
      step('edit_file', 'src/util.ts'),
    ])
    assert.equal(group?.title, 'Edited 2 files')

    const [search] = groupSteps([step('grep', 'TODO'), step('search', 'fixme')])
    assert.equal(search?.title, 'Searched the code 2 times')
  })

  it('keeps a step no family names apart, with its own label, and marks failures', () => {
    const groups = groupSteps([
      step('mcp', 'linear'),
      step('mcp', 'linear'),
      step('shell', 'pnpm build', 'error'),
    ])
    assert.deepEqual(
      groups.map((group) => [group.title, group.failed]),
      [
        ['mcp linear', false],
        ['mcp linear', false],
        ['Ran a command', true],
      ],
    )
  })

  it('keeps a group id stable as later steps join it', () => {
    const first = step('edit_file', 'a.ts')
    const before = groupSteps([first])
    const after = groupSteps([first, step('edit_file', 'b.ts')])
    assert.equal(before[0]?.id, after[0]?.id)
  })
})

describe('agent working line', () => {
  it('says what the agent is on from its last step', () => {
    assert.equal(
      thoughtSummary(
        [step('read_file', 'a.ts'), step('read_file', 'a.ts'), step('shell', 'pnpm test')],
        24_000,
      ),
      'Thought for 24s, read 1 file, ran 1 command',
    )
    assert.equal(workingVerb([]), 'Thinking')
    assert.equal(workingVerb([step('read_file', 'a.ts'), step('edit_file', 'a.ts')]), 'Editing')
    assert.equal(workingVerb([step('execute', 'pnpm test')]), 'Running')
    assert.equal(workingVerb([step('call_tool', null)]), 'Working')
  })

  it('formats elapsed time the way the status line shows it', () => {
    assert.equal(formatElapsed(-5), '0s')
    assert.equal(formatElapsed(45_400), '45s')
    assert.equal(formatElapsed(120_000), '2m 0s')
    assert.equal(formatElapsed(3_780_000), '1h 3m')
  })
})
