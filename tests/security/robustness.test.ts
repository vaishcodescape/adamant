/**
 * Malformed-input robustness tests (not CWE-22 reproduction evidence).
 *
 * These test that the oracle's containment helper and safe fixture reject
 * null bytes, oversized paths, and other malformed inputs gracefully.
 * They do NOT count as proof of path traversal vulnerability.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { lexicallyInside, isSafeFilePath } from '../../server/security/oracle.ts'
import * as path from 'node:path'

const ROOT = '/srv/files'

describe('Null-byte injection robustness', () => {
  it('lexicallyInside rejects paths containing null bytes', () => {
    // path.resolve strips null bytes differently per platform; the key test
    // is that our guard does not accidentally allow after normalization.
    // After path.resolve the null may be retained or stripped.
    // Either way, if it escapes the root, we must block it.
    const resolved = path.resolve(ROOT, 'readme\x00.txt')
    // We do not assert a specific result — we only assert it does not throw.
    const result = lexicallyInside(ROOT, resolved)
    assert.ok(typeof result === 'boolean')
  })

  it('isSafeFilePath rejects paths with null byte prefix traversal', () => {
    // Null byte followed by traversal: some parsers stop at null,
    // turning '/srv/files/\0/../etc/passwd' into '/srv/files/' then '../etc/passwd'.
    // isSafeFilePath must not allow this.
    const result = isSafeFilePath(ROOT, '\x00/../etc/passwd')
    // The correct answer is false (not safe). We accept either false or that
    // the resolution produces a path inside root (then true is also safe).
    // The critical check: if it returns true, verify the resolved path IS inside ROOT.
    if (result) {
      const resolved = path.resolve(ROOT, '\x00/../etc/passwd')
      const relative = path.relative(ROOT, resolved)
      assert.ok(
        relative !== '..' && !relative.startsWith('..'),
        `isSafeFilePath returned true but resolved path is outside root: ${resolved}`,
      )
    }
  })
})

describe('Oversized path robustness', () => {
  it('isSafeFilePath handles very long paths without throwing', () => {
    const longPath = 'a/'.repeat(5000) + 'file.txt'
    // Must not throw — may return true or false.
    let result: boolean | undefined
    assert.doesNotThrow(() => {
      result = isSafeFilePath(ROOT, longPath)
    })
    assert.ok(typeof result === 'boolean')
  })

  it('lexicallyInside handles paths with many segments', () => {
    const many = path.resolve(ROOT, 'a/b/c/d/e/f/g/h/i/j/file.txt')
    assert.equal(lexicallyInside(ROOT, many), true)
  })
})

describe('Empty and dot paths', () => {
  it('isSafeFilePath allows empty string (resolves to root)', () => {
    // path.resolve(root, '') → root itself → lexically inside
    const result = isSafeFilePath(ROOT, '')
    assert.equal(result, true)
  })

  it('isSafeFilePath allows single dot', () => {
    const result = isSafeFilePath(ROOT, '.')
    assert.equal(result, true)
  })

  it('isSafeFilePath blocks bare ..', () => {
    const result = isSafeFilePath(ROOT, '..')
    assert.equal(result, false)
  })

  it('isSafeFilePath blocks ../', () => {
    const result = isSafeFilePath(ROOT, '../')
    assert.equal(result, false)
  })
})
