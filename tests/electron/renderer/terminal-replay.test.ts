import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createReplayGate } from '../../../apps/desktop/src/renderer/lib/terminal/replay-gate.ts'
import {
  INPUT_CHUNK_LENGTH,
  chunkInput,
} from '../../../apps/desktop/src/renderer/lib/terminal/terminal-input.ts'

/** A pane that records what it was asked to draw and how many batches were confirmed. */
function pane() {
  const drawn: string[] = []
  let confirmed = 0
  const gate = createReplayGate((data, done) => {
    drawn.push(data)
    done()
  })
  const done = (): void => {
    confirmed += 1
  }
  return { gate, done, text: () => drawn.join(''), confirmed: () => confirmed }
}

describe('joining a snapshot to the live stream', () => {
  it('draws the snapshot, then live output that follows it', () => {
    const { gate, done, text } = pane()
    gate.snapshot('$ ls\r\n', 6, done)
    gate.live(6, 'a.txt\r\n', done)
    gate.live(13, '$ ', done)
    assert.equal(text(), '$ ls\r\na.txt\r\n$ ')
  })

  it('holds live output that arrives before the snapshot, and draws it after', () => {
    const { gate, done, text } = pane()
    gate.live(6, 'a.txt\r\n', done)
    gate.live(13, '$ ', done)
    assert.equal(text(), '', 'nothing is drawn ahead of the snapshot')
    gate.snapshot('$ ls\r\n', 6, done)
    assert.equal(text(), '$ ls\r\na.txt\r\n$ ')
  })

  it('drops live output the snapshot already holds, so nothing is drawn twice', () => {
    const { gate, done, text } = pane()
    gate.live(0, '$ ls\r\n', done)
    gate.live(6, 'a.txt\r\n', done)
    gate.snapshot('$ ls\r\na.txt\r\n', 13, done)
    gate.live(13, '$ ', done)
    assert.equal(text(), '$ ls\r\na.txt\r\n$ ')
  })

  it('draws only the part of a batch the snapshot did not reach', () => {
    const { gate, done, text } = pane()
    gate.snapshot('abc', 3, done)
    gate.live(1, 'bcdef', done)
    assert.equal(text(), 'abcdef')
  })

  it('ignores a batch delivered twice', () => {
    const { gate, done, text } = pane()
    gate.snapshot('', 0, done)
    gate.live(0, 'abc', done)
    gate.live(0, 'abc', done)
    assert.equal(text(), 'abc')
  })

  it('confirms every batch exactly once, drawn or dropped, so main is never left waiting', () => {
    const { gate, done, confirmed } = pane()
    gate.live(0, 'old', done)
    gate.live(3, 'new', done)
    assert.equal(confirmed(), 0, 'held batches are not confirmed until they are dealt with')
    gate.snapshot('old', 3, done)
    assert.equal(confirmed(), 3, 'the snapshot, the dropped batch and the drawn one')
  })
})

describe('cutting input for main', () => {
  it('sends ordinary typing as it is', () => {
    assert.deepEqual(chunkInput('ls -la\r', INPUT_CHUNK_LENGTH), ['ls -la\r'])
    assert.deepEqual(chunkInput('', INPUT_CHUNK_LENGTH), [])
  })

  it('cuts a large paste into pieces main accepts, losing nothing', () => {
    const paste = 'x'.repeat(INPUT_CHUNK_LENGTH * 3 + 17)
    const chunks = chunkInput(paste, INPUT_CHUNK_LENGTH)
    assert.equal(chunks.length, 4)
    assert.ok(chunks.every((chunk) => chunk.length <= INPUT_CHUNK_LENGTH))
    assert.ok(INPUT_CHUNK_LENGTH <= 65_536, 'a piece fits in one of main’s writes')
    assert.equal(chunks.join(''), paste)
  })

  it('never cuts between the two halves of one character', () => {
    const chunks = chunkInput('ab😀cd', 3)
    assert.deepEqual(chunks, ['ab', '😀c', 'd'])
    assert.equal(chunks.join(''), 'ab😀cd')
    assert.deepEqual(chunkInput('😀😀', 1), ['😀', '😀'])
  })
})
