import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  type AgentAttachment,
} from '../../../packages/desktop-contract/src/index.ts'
import {
  admitFiles,
  attachingBlock,
  attachmentRoom,
  attachmentSizeLabel,
  pastedFileName,
} from '../../../apps/desktop/src/renderer/lib/composer/attachments.ts'
import {
  draftAttachmentsOf,
  useComposerAttachmentStore,
} from '../../../apps/desktop/src/renderer/stores/composer/attachment-store.ts'
import {
  queueOf,
  useMessageQueueStore,
} from '../../../apps/desktop/src/renderer/stores/composer/message-queue-store.ts'

const attachment = (id: string, name = `${id}.png`): AgentAttachment => ({
  id,
  name,
  kind: 'image',
  size: 10,
  preview: null,
})

describe('files a paste or a drop brings', () => {
  it('holds Send while a file is still being read in', () => {
    assert.equal(attachingBlock(0), null)
    assert.equal(attachingBlock(2), 'A file is still being attached.')
  })

  it('admits what fits and says why the rest does not', () => {
    const { admitted, rejected } = admitFiles(
      [
        { name: 'shot.png', size: 2048 },
        { name: 'empty.txt', size: 0 },
        { name: 'video.mov', size: AGENT_ATTACHMENT_MAX_BYTES + 1 },
        { name: 'notes.md', size: 12 },
      ],
      0,
    )
    assert.deepEqual(
      admitted.map((file) => file.name),
      ['shot.png', 'notes.md'],
    )
    assert.deepEqual(rejected, ['empty.txt is empty.', 'video.mov is larger than 10 MB.'])
  })

  it('stops at the room the prompt has left', () => {
    const files = Array.from({ length: 3 }, (_, index) => ({ name: `f${String(index)}`, size: 1 }))
    const { admitted, rejected } = admitFiles(files, AGENT_ATTACHMENT_MAX_COUNT - 2)
    assert.equal(admitted.length, 2)
    assert.deepEqual(rejected, ['f2 was left out: a prompt takes up to 8 files.'])
    assert.equal(attachmentRoom(AGENT_ATTACHMENT_MAX_COUNT + 3), 0)
  })

  it('names a pasted screenshot by the time, and leaves a real name alone', () => {
    const at = new Date(2026, 10, 14, 9, 5, 7)
    assert.equal(pastedFileName('image.png', at), 'Pasted image 09.05.07.png')
    assert.equal(pastedFileName('diagram.png', at), 'diagram.png')
  })

  it('writes sizes the way the chip shows them', () => {
    assert.equal(attachmentSizeLabel(512), '512 B')
    assert.equal(attachmentSizeLabel(2048), '2 KB')
    assert.equal(attachmentSizeLabel(3 * 1024 * 1024), '3.0 MB')
  })
})

describe('attachments on a draft', () => {
  beforeEach(() => {
    useComposerAttachmentStore.setState({ drafts: {}, adding: {} })
    useMessageQueueStore.setState({ queues: {}, paused: {}, pauseReasons: {} })
  })

  it('keeps each chat its own files, once each', () => {
    const { add, remove } = useComposerAttachmentStore.getState()
    add('home', [attachment('a'), attachment('b')])
    add('home', [attachment('a')])
    add('workspace:/repo', [attachment('c')])
    const ids = (chatKey: string): string[] =>
      draftAttachmentsOf(useComposerAttachmentStore.getState().drafts, chatKey).map(
        (entry) => entry.id,
      )
    assert.deepEqual(ids('home'), ['a', 'b'])
    assert.deepEqual(ids('workspace:/repo'), ['c'])
    remove('home', 'a')
    assert.deepEqual(ids('home'), ['b'])
    assert.deepEqual(ids('nowhere'), [])
  })

  it('counts files still being read in, never below zero', () => {
    const { setAdding } = useComposerAttachmentStore.getState()
    setAdding('home', 2)
    setAdding('home', -1)
    assert.equal(useComposerAttachmentStore.getState().adding.home, 1)
    setAdding('home', -5)
    assert.equal(useComposerAttachmentStore.getState().adding.home, 0)
  })

  it('travels with the queued prompt, and editing the text keeps it', () => {
    const queue = useMessageQueueStore.getState()
    assert.equal(queue.enqueue('home', 'look at this', 'agent', [attachment('a')]), true)
    assert.equal(queue.enqueue('home', 'no files', 'agent'), true)
    const [first, second] = queueOf(useMessageQueueStore.getState().queues, 'home')
    assert.deepEqual(
      first?.attachments.map((entry) => entry.id),
      ['a'],
    )
    assert.deepEqual(second?.attachments, [])
    queue.update('home', first?.id ?? '', 'look at this instead')
    queue.renew('home', first?.id ?? '')
    const [edited] = queueOf(useMessageQueueStore.getState().queues, 'home')
    assert.equal(edited?.text, 'look at this instead')
    assert.deepEqual(
      edited?.attachments.map((entry) => entry.id),
      ['a'],
    )
  })
})
