import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import type { PerformanceFinding } from '@adamant/desktop-contract'
import {
  checkFixPrompt,
  isCheckFixQueued,
  isFixQueued,
  queueCheckFix,
  performanceFixPrompt,
  queuePerformanceFixes,
} from '../../../apps/desktop/src/renderer/lib/agent/queue-fixes.ts'
import {
  MAX_QUEUED_MESSAGES,
  queueOf,
  useMessageQueueStore,
} from '../../../apps/desktop/src/renderer/stores/composer/message-queue-store.ts'

const finding = (overrides: Partial<PerformanceFinding> = {}): PerformanceFinding => ({
  title: 'N+1 query in listUsers',
  impact: 'medium',
  category: 'perf-io',
  file: 'src/users.ts',
  line: 42,
  evidence: 'One query per user inside the loop.',
  fix: 'Load the users in one query.',
  effort: 'small',
  ...overrides,
})

const queued = (chatKey: string) => queueOf(useMessageQueueStore.getState().queues, chatKey)

describe('agent fix queue', () => {
  beforeEach(() => {
    useMessageQueueStore.setState({ queues: {}, paused: {}, pauseReasons: {} })
  })

  it('writes a prompt that names the finding, its place, evidence and fix', () => {
    const prompt = performanceFixPrompt(finding(), 'abcdef1234')
    assert.match(
      prompt,
      /^Fix the performance issue "N\+1 query in listUsers" in src\/users\.ts:42\./,
    )
    assert.match(prompt, /found at abcdef1/)
    assert.match(prompt, /Why it is slow: One query per user/)
    assert.match(prompt, /Suggested fix: Load the users/)
  })

  it('leaves out a missing line, evidence and fix', () => {
    const prompt = performanceFixPrompt(finding({ line: null, evidence: '', fix: '' }), null)
    assert.match(prompt, /in src\/users\.ts\./)
    assert.doesNotMatch(prompt, /Why it is slow|Suggested fix|found at/)
  })

  it('queues agent-mode fixes worst impact first', () => {
    const added = queuePerformanceFixes(
      'repo',
      [
        finding({ title: 'low one', impact: 'low' }),
        finding({ title: 'critical one', impact: 'critical' }),
      ],
      null,
    )
    assert.equal(added, 2)
    assert.deepEqual(
      queued('repo').map((message) => [message.mode, message.text.split('"')[1]]),
      [
        ['agent', 'critical one'],
        ['agent', 'low one'],
      ],
    )
  })

  it('does not queue a fix that is already waiting, even from a newer scan', () => {
    assert.equal(queuePerformanceFixes('repo', [finding()], 'aaaaaaa'), 1)
    assert.ok(isFixQueued('repo', finding()))
    assert.equal(queuePerformanceFixes('repo', [finding()], 'bbbbbbb'), 0)
    assert.equal(queued('repo').length, 1)
    assert.equal(isFixQueued('other', finding()), false)
  })

  it('stops when the queue is full', () => {
    const many = Array.from({ length: MAX_QUEUED_MESSAGES + 5 }, (_, index) =>
      finding({ title: `finding ${String(index)}` }),
    )
    assert.equal(queuePerformanceFixes('repo', many, null), MAX_QUEUED_MESSAGES)
  })

  it('queues one fix per failing check, naming it and its log', () => {
    const check = {
      id: 'c1',
      name: 'test (node 22)',
      workflow: null,
      sha: '0123456789abcdef',
      branch: 'main',
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/o/r/actions/runs/1',
      updatedAt: '2026-11-13T00:00:00Z',
    }
    assert.match(
      checkFixPrompt(check),
      /^Fix the failing CI check "test \(node 22\)" on main \(0123456\)\./,
    )
    assert.match(checkFixPrompt(check), /actions\/runs\/1/)
    assert.equal(
      queueCheckFix('repo', check, { provider: 'cursor', access: 'supervised', model: 'composer' }),
      true,
    )
    assert.equal(isCheckFixQueued('repo', check), true)
    assert.deepEqual(queued('repo')[0]?.selection, {
      provider: 'cursor',
      access: 'supervised',
      model: 'composer',
    })
    assert.equal(queueCheckFix('repo', check), false)
    assert.equal(queued('repo').length, 1)
    assert.equal(queued('repo')[0]?.mode, 'agent')
  })
})

describe('queueing after a failed fix', () => {
  beforeEach(() => {
    useMessageQueueStore.setState({ queues: {}, paused: {}, pauseReasons: {} })
  })

  it('lifts an error hold and renews the failed head so the new fix is not stuck behind it', async () => {
    const { useAgentRunStore } =
      await import('../../../apps/desktop/src/renderer/stores/composer/agent-run-store.ts')
    queuePerformanceFixes('chat', [finding()], null)
    const failedId = queued('chat')[0]?.id ?? ''
    useMessageQueueStore.getState().setPaused('chat', true, 'error')
    useAgentRunStore.setState({
      turns: {
        chat: {
          state: 'failed',
          runId: 'r',
          messageId: failedId,
          summary: null,
          patch: null,
          error: 'x',
          steps: [],
          plan: null,
        },
      },
    })
    assert.equal(queuePerformanceFixes('chat', [finding({ title: 'Other' })], null), 1)
    const state = useMessageQueueStore.getState()
    assert.equal(state.paused.chat, undefined)
    assert.equal(queued('chat').length, 2)
    assert.notEqual(queued('chat')[0]?.id, failedId)
  })

  it('leaves a hold the person put on by hand', () => {
    useMessageQueueStore.getState().setPaused('chat', true, 'manual')
    queuePerformanceFixes('chat', [finding()], null)
    assert.equal(useMessageQueueStore.getState().paused.chat, true)
  })
})
