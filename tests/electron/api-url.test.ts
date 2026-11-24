import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_API_URL, parseSse, resolveApiUrl } from '../../apps/desktop/src/main/api-url.mts'

describe('resolveApiUrl', () => {
  it('defaults to the local API', () => {
    assert.equal(resolveApiUrl(undefined), DEFAULT_API_URL)
    assert.equal(resolveApiUrl(''), DEFAULT_API_URL)
  })

  it('accepts https anywhere and http only on this machine', () => {
    assert.equal(resolveApiUrl('https://api.example.com'), 'https://api.example.com')
    assert.equal(resolveApiUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787')
    assert.throws(() => resolveApiUrl('http://api.example.com'), /https/)
  })

  it('refuses anything the session token should not be sent to', () => {
    assert.throws(() => resolveApiUrl('https://user:pw@api.example.com'), /credentials/)
    assert.throws(() => resolveApiUrl('https://api.example.com/v1'), /origin/)
    assert.throws(() => resolveApiUrl('https://api.example.com/?x=1'), /origin/)
    assert.throws(() => resolveApiUrl('file:///etc/passwd'), /https/)
    assert.throws(() => resolveApiUrl('not a url'), /valid/)
  })
})

describe('parseSse', () => {
  it('splits complete frames and keeps the unfinished tail', () => {
    const { frames, rest } = parseSse(
      'id: a1\nevent: audit:run.patched\ndata: {"x":1}\n\n: heartbeat\n\nid: a2\ndata: par',
    )
    assert.deepEqual(frames, [{ id: 'a1', event: 'audit:run.patched', data: '{"x":1}' }])
    assert.equal(rest, 'id: a2\ndata: par')
  })

  it('joins multi-line data and accepts CRLF', () => {
    const { frames } = parseSse('data: one\r\ndata: two\r\n\r\n')
    assert.deepEqual(frames, [{ id: '', event: 'message', data: 'one\ntwo' }])
  })

  it('drops comment-only frames', () => {
    assert.deepEqual(parseSse(': keep-alive\n\n').frames, [])
  })

  it('preserves a multiline event across every possible network split', () => {
    for (const newline of ['\r\n', '\r', '\n']) {
      const text = ['id: 4', 'data: one', 'data: two', '', ''].join(newline)
      for (let split = 0; split <= text.length; split++) {
        const first = parseSse(text.slice(0, split))
        const last = parseSse(first.rest + text.slice(split), true)
        assert.deepEqual(
          [...first.frames, ...last.frames],
          [{ id: '4', event: 'message', data: 'one\ntwo' }],
        )
        assert.equal(last.rest, '')
      }
    }
  })
})
