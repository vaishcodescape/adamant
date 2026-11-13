import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AGENT_MODE_POLICIES,
  AgentMode,
  AgentTurnSettings,
  parseTaskSplitProposal,
  sessionSettingsForMode,
  type SessionSettings,
} from '@adamant/contract'
import { AGENT_MODES, isAgentMode } from '../../packages/desktop-contract/src/index.ts'

const writable: SessionSettings = {
  cwd: '/repo',
  sandbox: 'workspace-write',
  approvals: 'ask',
}

const task = (title: string) => ({ title, prompt: `Do ${title}` })

describe('agent modes', () => {
  it('keeps the shared mirror in step with the contract', () => {
    assert.deepEqual([...AGENT_MODES], AgentMode.options)
    assert.equal(isAgentMode('plan'), true)
    assert.equal(isAgentMode('review'), false)
  })

  it('rejects write access for plan and multi-task turns', () => {
    for (const mode of ['plan', 'multi-task'] as const) {
      assert.equal(AgentTurnSettings.safeParse({ mode, session: writable }).success, false)
      assert.equal(
        AgentTurnSettings.safeParse({ mode, session: { ...writable, sandbox: 'read-only' } })
          .success,
        true,
      )
    }
    for (const mode of ['agent', 'debug'] as const) {
      assert.equal(AgentTurnSettings.safeParse({ mode, session: writable }).success, true)
    }
  })

  it('narrows the sandbox to the mode and never widens it', () => {
    const readOnly: SessionSettings = { ...writable, sandbox: 'read-only' }
    for (const mode of AgentMode.options) {
      const narrowed = sessionSettingsForMode(mode, writable)
      assert.equal(
        narrowed.sandbox,
        AGENT_MODE_POLICIES[mode].sandbox === 'read-only' ? 'read-only' : 'workspace-write',
      )
      assert.equal(sessionSettingsForMode(mode, readOnly).sandbox, 'read-only')
      assert.ok(AgentTurnSettings.safeParse({ mode, session: narrowed }).success)
    }
  })

  it('reads a split proposal from raw JSON or a fenced reply', () => {
    const raw = JSON.stringify({ tasks: [task('a'), task('b')] })
    assert.deepEqual(
      parseTaskSplitProposal(raw)?.tasks.map((entry) => entry.title),
      ['a', 'b'],
    )
    const fenced = `Here is the split:\n\`\`\`json\n${raw}\n\`\`\`\nConfirm to start.`
    assert.equal(parseTaskSplitProposal(fenced)?.tasks.length, 2)
  })

  it('refuses a split that is not a whole valid proposal', () => {
    const tooFew = JSON.stringify({ tasks: [task('a')] })
    const tooMany = JSON.stringify({
      tasks: Array.from({ length: 9 }, (_, index) => task(String(index))),
    })
    const blankTitle = JSON.stringify({ tasks: [task('a'), { title: ' ', prompt: 'x' }] })
    for (const reply of [tooFew, tooMany, blankTitle, 'no json here', '{ not json }']) {
      assert.equal(parseTaskSplitProposal(reply), null)
    }
  })
})
