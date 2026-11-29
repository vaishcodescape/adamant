import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  HOME_CHAT_KEY,
  MAX_QUEUED_MESSAGES,
  moveQueued,
  queueOf,
  useMessageQueueStore,
} from '../../../apps/desktop/src/renderer/stores/composer/message-queue-store.ts'

const texts = (chatKey: string): string[] =>
  queueOf(useMessageQueueStore.getState().queues, chatKey).map((message) => message.text)

describe('message queue store', () => {
  beforeEach(() => {
    useMessageQueueStore.setState({ queues: {}, paused: {} })
  })

  it('queues trimmed prompts per chat and refuses blank ones', () => {
    const { enqueue } = useMessageQueueStore.getState()
    assert.equal(enqueue(HOME_CHAT_KEY, '  first  ', 'agent'), true)
    assert.equal(enqueue(HOME_CHAT_KEY, '   ', 'agent'), false)
    assert.equal(enqueue('workspace:/repo', 'other chat', 'agent'), true)
    assert.deepEqual(texts(HOME_CHAT_KEY), ['first'])
    assert.deepEqual(texts('workspace:/repo'), ['other chat'])
  })

  it('keeps the queued folder, provider, and model through editing and retry', () => {
    const store = useMessageQueueStore.getState()
    const selection = {
      provider: 'openrouter' as const,
      model: 'vendor/model-a',
      access: 'supervised' as const,
    }
    store.enqueue(HOME_CHAT_KEY, 'First', 'agent', [], selection, '/first')
    store.enqueue(
      HOME_CHAT_KEY,
      'Second',
      'agent',
      [],
      { ...selection, model: 'vendor/model-b' },
      '/second',
    )
    const first = queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY)[0]
    assert.ok(first)
    store.update(HOME_CHAT_KEY, first.id, 'Edited')
    store.renew(HOME_CHAT_KEY, first.id)
    assert.deepEqual(
      queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY).map((message) => [
        message.folderPath,
        message.selection?.model,
      ]),
      [
        ['/first', 'vendor/model-a'],
        ['/second', 'vendor/model-b'],
      ],
    )
  })

  it('binds the created worktree only to the prompt that requested it', () => {
    const store = useMessageQueueStore.getState()
    const createFolder = async () => '/new-worktree'
    store.enqueue(
      HOME_CHAT_KEY,
      'Use a new worktree',
      'agent',
      [],
      undefined,
      undefined,
      createFolder,
    )
    store.enqueue(HOME_CHAT_KEY, 'Use the current folder', 'agent', [], undefined, '/other')
    const [first, second] = queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY)
    assert.ok(first && second)
    assert.equal(first.createFolder, createFolder)
    store.move(HOME_CHAT_KEY, second.id, first.id)
    store.bindFolder(HOME_CHAT_KEY, first.id, '/new-worktree')
    const queue = queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY)
    assert.deepEqual(
      queue.map((message) => message.folderPath),
      ['/other', '/new-worktree'],
    )
    assert.equal(queue[1]?.createFolder, undefined)
  })

  it('refuses a prompt once the queue is full', () => {
    const { enqueue } = useMessageQueueStore.getState()
    for (let index = 0; index < MAX_QUEUED_MESSAGES; index += 1) {
      assert.equal(enqueue(HOME_CHAT_KEY, `prompt ${index}`, 'agent'), true)
    }
    assert.equal(enqueue(HOME_CHAT_KEY, 'one too many', 'agent'), false)
    assert.equal(texts(HOME_CHAT_KEY).length, MAX_QUEUED_MESSAGES)
  })

  it('edits, reorders and deletes, dropping an emptied chat', () => {
    const store = useMessageQueueStore.getState()
    store.enqueue(HOME_CHAT_KEY, 'a', 'agent')
    store.enqueue(HOME_CHAT_KEY, 'b', 'agent')
    store.enqueue(HOME_CHAT_KEY, 'c', 'agent')
    const [a, , c] = queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY)
    assert.ok(a !== undefined && c !== undefined)

    store.update(HOME_CHAT_KEY, a.id, '  a2 ')
    store.update(HOME_CHAT_KEY, a.id, '   ')
    store.move(HOME_CHAT_KEY, c.id, a.id)
    assert.deepEqual(texts(HOME_CHAT_KEY), ['c', 'a2', 'b'])

    for (const message of queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY)) {
      store.remove(HOME_CHAT_KEY, message.id)
    }
    assert.equal(Object.hasOwn(useMessageQueueStore.getState().queues, HOME_CHAT_KEY), false)
  })

  it('keeps the mode a prompt was sent in, through edits', () => {
    const store = useMessageQueueStore.getState()
    store.enqueue(HOME_CHAT_KEY, 'plan this', 'plan')
    store.enqueue(HOME_CHAT_KEY, 'split this', 'multi-task')
    const [plan] = queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY)
    assert.ok(plan !== undefined)
    store.update(HOME_CHAT_KEY, plan.id, 'plan this better')
    assert.deepEqual(
      queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY).map((message) => [
        message.text,
        message.mode,
      ]),
      [
        ['plan this better', 'plan'],
        ['split this', 'multi-task'],
      ],
    )
  })

  it('promotes a waiting prompt to the front', () => {
    const store = useMessageQueueStore.getState()
    store.enqueue(HOME_CHAT_KEY, 'a', 'agent')
    store.enqueue(HOME_CHAT_KEY, 'b', 'agent')
    store.enqueue(HOME_CHAT_KEY, 'c', 'agent')
    const [, b] = queueOf(useMessageQueueStore.getState().queues, HOME_CHAT_KEY)
    assert.ok(b !== undefined)
    store.promote(HOME_CHAT_KEY, b.id)
    assert.deepEqual(texts(HOME_CHAT_KEY), ['b', 'a', 'c'])
    store.promote(HOME_CHAT_KEY, b.id)
    assert.deepEqual(texts(HOME_CHAT_KEY), ['b', 'a', 'c'])
  })

  it('pauses and resumes one chat', () => {
    const { setPaused } = useMessageQueueStore.getState()
    setPaused(HOME_CHAT_KEY, true)
    assert.deepEqual(useMessageQueueStore.getState().paused, { [HOME_CHAT_KEY]: true })
    setPaused(HOME_CHAT_KEY, false)
    assert.deepEqual(useMessageQueueStore.getState().paused, {})
  })

  it('leaves the list alone for unknown or identical ids', () => {
    const queue = [
      { id: '1', text: 'one', mode: 'agent' as const, attachments: [] },
      { id: '2', text: 'two', mode: 'agent' as const, attachments: [] },
    ]
    assert.equal(moveQueued(queue, '1', '1'), queue)
    assert.equal(moveQueued(queue, 'missing', '1'), queue)
    assert.deepEqual(
      moveQueued(queue, '2', '1').map((message) => message.id),
      ['2', '1'],
    )
  })
})
