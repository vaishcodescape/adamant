import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  fileRevision,
  isLosslessUtf8,
  isRevision,
  temporarySiblingName,
  writeDecision,
} from '../../apps/desktop/src/main/workspace-file-write-rules.mts'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('fileRevision', () => {
  it('is the SHA-256 of the bytes as lowercase hex', () => {
    assert.equal(
      fileRevision(bytes('hello\n')),
      '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03',
    )
    assert.ok(isRevision(fileRevision(bytes(''))))
  })

  it('tells CRLF from LF', () => {
    assert.notEqual(fileRevision(bytes('a\n')), fileRevision(bytes('a\r\n')))
  })
})

describe('isRevision', () => {
  it('accepts only 64 lowercase hex characters', () => {
    assert.equal(isRevision('a'.repeat(64)), true)
    assert.equal(isRevision('A'.repeat(64)), false)
    assert.equal(isRevision('a'.repeat(63)), false)
    assert.equal(isRevision(null), false)
  })
})

describe('isLosslessUtf8', () => {
  it('accepts UTF-8, a byte-order mark included', () => {
    assert.equal(isLosslessUtf8(bytes('héllo ✓')), true)
    assert.equal(isLosslessUtf8(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), true)
  })

  it('refuses bytes that are not UTF-8, such as Latin-1', () => {
    assert.equal(isLosslessUtf8(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), false)
  })
})

describe('writeDecision', () => {
  const a = 'a'.repeat(64)
  const b = 'b'.repeat(64)
  const c = 'c'.repeat(64)

  it('writes while the disk holds the expected revision', () => {
    assert.equal(writeDecision({ current: a, expected: a, next: b }), 'write')
  })

  it('creates a file only where there is none', () => {
    assert.equal(writeDecision({ current: null, expected: null, next: b }), 'write')
    assert.equal(writeDecision({ current: a, expected: null, next: b }), 'conflict')
  })

  it('refuses when the file changed or went since it was read', () => {
    assert.equal(writeDecision({ current: c, expected: a, next: b }), 'conflict')
    assert.equal(writeDecision({ current: null, expected: a, next: b }), 'conflict')
  })

  it('treats text already on disk as saved, so a retried save is harmless', () => {
    assert.equal(writeDecision({ current: b, expected: a, next: b }), 'already-saved')
    assert.equal(writeDecision({ current: a, expected: a, next: a }), 'already-saved')
  })
})

describe('temporarySiblingName', () => {
  it('is hidden and names the file it stands in for', () => {
    assert.equal(temporarySiblingName('app.ts', 'n1'), '.app.ts.adamant-n1.tmp')
  })
})
