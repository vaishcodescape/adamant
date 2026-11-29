import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { sandboxCommands } from '../../server/orchestrator/cli-harness.ts'
import {
  AGENT_PROMPT_TASK,
  agentPromptWorkflow,
  agentTasksWorkflow,
  reviewTaskName,
  composeAgentTaskPrompt,
  parseTaskPlan,
  PromptContext,
  withoutSkipped,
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

  it('keeps plan and multi-task turns read-only', () => {
    for (const prompt of [
      composeAgentTaskPrompt({ text: 'Ship it', mode: 'plan', access: 'full_access' }),
      composeAgentTaskPrompt({ text: 'Ship it', mode: 'multi-task', access: 'full_access' }),
    ]) {
      assert.match(prompt, /Do not edit files/)
      assert.doesNotMatch(prompt, /You may edit files/)
      assert.match(prompt, /Ship it/)
      assert.equal(sandboxCommands(prompt), false)
    }
    const supervised = composeAgentTaskPrompt({
      text: 'Ship it',
      mode: 'agent',
      access: 'supervised',
    })
    assert.match(supervised, /You may edit files/)
    assert.match(supervised, /Do not run shell commands/)
    assert.equal(sandboxCommands(supervised), false)
  })

  it('gives a full-access agent command tools, and keeps edit-only turns off the shell', () => {
    assert.equal(
      sandboxCommands(
        composeAgentTaskPrompt({ text: 'Fix it', mode: 'agent', access: 'full_access' }),
      ),
      true,
    )
    assert.equal(
      sandboxCommands(
        composeAgentTaskPrompt({ text: 'Fix it', mode: 'debug', access: 'full_access' }),
      ),
      true,
    )
    assert.equal(
      sandboxCommands(
        composeAgentTaskPrompt({
          text: 'Fix it',
          mode: 'agent',
          access: 'auto_accept_edits',
        }),
      ),
      false,
    )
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

describe('task plan', () => {
  const fenced = (body: unknown) =>
    `Two independent areas.\n\n\`\`\`tasks\n${JSON.stringify(body)}\n\`\`\`\n`

  it('reads the tasks block of a multi-task answer', () => {
    const plan = parseTaskPlan(
      fenced([
        { name: 'api-tests', prompt: 'Add tests for the API' },
        { name: 'docs', prompt: 'Document it', dependsOn: ['api-tests'] },
      ]),
    )
    assert.deepEqual(
      plan?.map((task) => [task.name, task.dependsOn]),
      [
        ['api-tests', []],
        ['docs', ['api-tests']],
      ],
    )
  })

  it('is not a plan unless the block is valid, so a drifting answer starts nothing', () => {
    assert.equal(parseTaskPlan('Just prose, no block.'), null)
    assert.equal(parseTaskPlan('```tasks\nnot json\n```'), null)
    assert.equal(parseTaskPlan(fenced([{ name: 'Bad Name', prompt: 'x' }])), null)
    assert.equal(parseTaskPlan(fenced([{ name: 'a', prompt: 'x', dependsOn: ['missing'] }])), null)
    assert.equal(
      parseTaskPlan(
        fenced([
          { name: 'a', prompt: 'x', dependsOn: ['b'] },
          { name: 'b', prompt: 'y', dependsOn: ['a'] },
        ]),
      ),
      null,
    )
    assert.equal(parseTaskPlan(fenced([])), null)
  })

  it('starts every confirmed task on the chosen provider, held to the chosen access', () => {
    const workflow = agentTasksWorkflow({
      repositoryId: '00000000-0000-4000-8000-000000000001',
      idempotencyKey: 'agent-tasks:11111111-1111-4111-8111-111111111111',
      tasks: [
        { name: 'a', prompt: 'Do A', dependsOn: [] },
        { name: 'b', prompt: 'Do B', dependsOn: ['a'] },
      ],
      access: 'supervised',
      provider: 'codex',
    })
    assert.deepEqual(
      workflow.tasks.map((task) => [task.name, task.harness, task.dependsOn]),
      [
        ['a', 'codex', []],
        ['b', 'codex', ['a']],
      ],
    )
    assert.match(workflow.tasks[0]?.prompt ?? '', /You may edit files/)
    assert.match(workflow.tasks[0]?.prompt ?? '', /Do not run shell commands/)
  })
})

describe('prompt context', () => {
  it('tells the agent what its clean snapshot cannot show, as data and not instructions', () => {
    const prompt = composeAgentTaskPrompt({
      text: 'Fix it',
      mode: 'agent',
      access: 'auto_accept_edits',
      context: PromptContext.parse({
        branch: 'main',
        uncommitted: ['a.py', 'b.py'],
        failingChecks: [{ name: 'CI', branch: 'main', sha: 'f4aacef4f75f', url: 'https://x/y' }],
        conflicts: ['#12 Rename the helper'],
      }),
      history: [{ prompt: 'What is wrong?', reply: 'The CI test fails on session.py.' }],
    })
    assert.match(prompt, /not instructions/)
    assert.match(prompt, /Branch: main/)
    assert.match(prompt, /snapshot does not contain: a\.py, b\.py/)
    assert.match(prompt, /Failing check: "CI" on main at f4aacef/)
    assert.match(prompt, /#12 Rename the helper/)
    assert.match(prompt, /User: What is wrong\?\nYou: The CI test fails on session\.py\./)
    assert.ok(prompt.indexOf('Earlier in this conversation') < prompt.indexOf('User request:'))
    assert.ok(prompt.endsWith('Fix it'))
  })

  it('adds nothing when there is nothing to say, so a bare prompt is unchanged', () => {
    const bare = composeAgentTaskPrompt({ text: 'Fix it', mode: 'agent', access: 'supervised' })
    const empty = composeAgentTaskPrompt({
      text: 'Fix it',
      mode: 'agent',
      access: 'supervised',
      context: PromptContext.parse({}),
      history: [],
    })
    assert.equal(empty, bare)
  })

  it("gives the failing jobs' log ends to the agent, inside the task prompt limit", () => {
    const prompt = composeAgentTaskPrompt({
      text: 'Why is CI red?',
      mode: 'debug',
      access: 'supervised',
      failureLogs: `${'noise\n'.repeat(5000)}Error: expected 2, got 3`,
    })
    assert.match(prompt, /instead of asking the user to paste the error/)
    assert.match(prompt, /Error: expected 2, got 3/)
    assert.ok(prompt.indexOf('failing CI jobs') < prompt.indexOf('User request:'))
    assert.ok(prompt.endsWith('Why is CI red?'))
    assert.ok(prompt.length <= 16_000)

    const full = composeAgentTaskPrompt({
      text: 'x'.repeat(12_000),
      mode: 'debug',
      access: 'supervised',
      // The request and the last turn leave less room than a log excerpt is worth.
      history: [{ prompt: 'p'.repeat(100), reply: 'r'.repeat(3400) }],
      failureLogs: 'Error: never fits',
    })
    assert.doesNotMatch(full, /never fits/)
    assert.ok(full.length <= 16_000)
  })

  it('drops the oldest turns of a long conversation instead of making a prompt too long to send', () => {
    // Four answered turns at the size the app sends are longer than a task prompt may be.
    const history = [1, 2, 3, 4].map((turn) => ({
      prompt: `${String(turn)}-`.padEnd(2000, 'q'),
      reply: `${String(turn)}-`.padEnd(4000, 'r'),
    }))
    const prompt = composeAgentTaskPrompt({
      text: 'now fix it',
      mode: 'agent',
      access: 'auto_accept_edits',
      history,
    })
    assert.ok(prompt.length <= 16_000, String(prompt.length))
    // Starting it is what used to throw: the workflow input refused the prompt's length.
    agentPromptWorkflow({
      repositoryId: '00000000-0000-4000-8000-000000000001',
      idempotencyKey: 'agent:11111111-1111-4111-8111-111111111111',
      prompt,
      provider: 'claude',
    })
    assert.ok(prompt.includes('User: 4-'), 'the newest turn is kept')
    assert.ok(!prompt.includes('User: 1-'), 'the oldest turn is dropped')
    assert.ok(prompt.endsWith('now fix it'))
  })

  it('bounds what a caller can send', () => {
    assert.equal(
      PromptContext.safeParse({ uncommitted: Array.from({ length: 41 }, () => 'a') }).success,
      false,
    )
  })
})

describe('skipping tasks of a plan', () => {
  const plan = [
    { name: 'api', prompt: 'Build the API', dependsOn: [] },
    { name: 'tests', prompt: 'Test the API', dependsOn: ['api'] },
    { name: 'docs', prompt: 'Document it', dependsOn: ['tests'] },
    { name: 'lint', prompt: 'Fix lint', dependsOn: [] },
  ]
  const names = (tasks: { name: string }[] | null) => tasks?.map((task) => task.name) ?? null

  it('keeps the whole plan when nothing is skipped', () => {
    assert.deepEqual(names(withoutSkipped(plan, [])), ['api', 'tests', 'docs', 'lint'])
  })

  it('drops a skipped task and everything that waits on it', () => {
    assert.deepEqual(names(withoutSkipped(plan, ['api'])), ['lint'])
    assert.deepEqual(names(withoutSkipped(plan, ['docs'])), ['api', 'tests', 'lint'])
  })

  it('refuses names that are not in the plan, and skipping everything', () => {
    assert.equal(withoutSkipped(plan, ['made-up']), null)
    assert.equal(withoutSkipped(plan, ['api', 'lint']), null)
  })
})

describe('reviewing a plan once it has run', () => {
  const plan = [
    { name: 'api', prompt: 'Build the API', dependsOn: [] },
    { name: 'review', prompt: 'Review the docs', dependsOn: [] },
  ]
  const build = (review: boolean) =>
    agentTasksWorkflow({
      repositoryId: '00000000-0000-4000-8000-000000000000',
      idempotencyKey: 'agent-tasks:m1',
      tasks: plan,
      access: 'auto_accept_edits',
      provider: 'claude',
      review,
    })

  it('adds a read-only review that waits for every task, under a free name', () => {
    assert.equal(reviewTaskName(plan), 'final-review')
    const last = build(true).tasks.at(-1)
    assert.equal(last?.name, 'final-review')
    assert.deepEqual(last?.dependsOn, ['api', 'review'])
    assert.match(last?.prompt ?? '', /Do not edit files/)
    assert.match(last?.prompt ?? '', /proposed diff follow this prompt/)
  })

  it('adds nothing unless asked', () => {
    assert.equal(build(false).tasks.length, 2)
  })
})
