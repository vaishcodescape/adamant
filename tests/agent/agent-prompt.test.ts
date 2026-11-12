import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AGENT_PROMPT_TASK,
  agentPromptWorkflow,
  composeAgentTaskPrompt,
} from '../../server/orchestrator/contract.ts'

describe('agent prompt workflow', () => {
  it('sends one task on the chosen provider harness', () => {
    const workflow = agentPromptWorkflow({
      repositoryId: '00000000-0000-4000-8000-000000000001',
      idempotencyKey: 'agent:11111111-1111-4111-8111-111111111111',
      prompt: 'Fix the flaky test',
      provider: 'claude',
    })
    assert.deepEqual(
      workflow.tasks.map((task) => [task.name, task.harness, task.dependsOn]),
      [[AGENT_PROMPT_TASK, 'claude', []]],
    )
    assert.equal(workflow.tasks[0]?.prompt, 'Fix the flaky test')
  })

  it('keeps plan, multi-task and supervised turns read-only', () => {
    for (const prompt of [
      composeAgentTaskPrompt({ text: 'Ship it', mode: 'plan', access: 'full_access' }),
      composeAgentTaskPrompt({ text: 'Ship it', mode: 'multi-task', access: 'full_access' }),
      composeAgentTaskPrompt({ text: 'Ship it', mode: 'agent', access: 'supervised' }),
    ]) {
      assert.match(prompt, /Do not edit files/)
      assert.doesNotMatch(prompt, /You may edit files/)
      assert.match(prompt, /Ship it/)
    }
  })

  it('lets agent and debug turns edit the snapshot when access is not supervised', () => {
    const prompt = composeAgentTaskPrompt({
      text: 'Rename the helper',
      mode: 'agent',
      access: 'auto_accept_edits',
    })
    assert.match(prompt, /You may edit files in this snapshot/)
    assert.match(prompt, /Rename the helper/)
    assert.doesNotMatch(prompt, /Do not edit files/)
  })
})
