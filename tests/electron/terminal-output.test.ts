import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  OUTPUT_BATCH_INTERVAL_MS,
  createFlowControl,
  createOutputBatcher,
  createScrollback,
  type BatchClock,
} from '../../apps/desktop/src/main/terminal/output.mts'
import {
  createCwdScanner,
  foregroundProcessName,
  parseLsofCwd,
  pathFromFileUrl,
} from '../../apps/desktop/src/main/terminal/tracking.mts'

/** A clock the test moves by hand; timers fire when time reaches them. */
function fakeClock(): BatchClock & { advance(ms: number): void } {
  let now = 0
  let nextHandle = 1
  const timers = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => now,
    setTimer: (callback, delayMs) => {
      const handle = nextHandle++
      timers.set(handle, { at: now + delayMs, callback })
      return handle
    },
    clearTimer: (handle) => void timers.delete(handle as number),
    advance(ms) {
      const until = now + ms
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (due === undefined) break
        timers.delete(due[0])
        now = due[1].at
        due[1].callback()
      }
      now = until
    },
  }
}

function batcherUnderTest() {
  const clock = fakeClock()
  const sent: Array<{ at: number; data: string; offset: number }> = []
  const batcher = createOutputBatcher({
    intervalMs: OUTPUT_BATCH_INTERVAL_MS,
    clock,
    send: (data, offset) => sent.push({ at: clock.now(), data, offset }),
  })
  return { clock, sent, batcher }
}

describe('output batching', () => {
  it('sends the first output after a quiet spell at once', () => {
    const { sent, batcher } = batcherUnderTest()
    batcher.push('$ ', 0)
    assert.deepEqual(sent, [{ at: 0, data: '$ ', offset: 0 }])
  })

  it('never sends more than one message per interval, however noisy the program', () => {
    const { clock, sent, batcher } = batcherUnderTest()
    let offset = 0
    // 1000 chunks over 100ms, as a build log would arrive.
    for (let step = 0; step < 1000; step += 1) {
      batcher.push('line\n', offset)
      offset += 5
      clock.advance(0.1)
    }
    clock.advance(OUTPUT_BATCH_INTERVAL_MS)
    assert.ok(sent.length <= Math.ceil(100 / OUTPUT_BATCH_INTERVAL_MS) + 2, `${sent.length} sent`)
    for (let index = 1; index < sent.length; index += 1) {
      const gap = (sent[index]?.at ?? 0) - (sent[index - 1]?.at ?? 0)
      assert.ok(gap >= OUTPUT_BATCH_INTERVAL_MS - 1e-9, `messages ${gap}ms apart`)
    }
  })

  it('loses nothing and keeps the order, with each message placed by its offset', () => {
    const { clock, sent, batcher } = batcherUnderTest()
    const chunks = ['ab', 'cde', 'f', 'ghij', 'k']
    let offset = 0
    for (const chunk of chunks) {
      batcher.push(chunk, offset)
      offset += chunk.length
      clock.advance(3)
    }
    clock.advance(OUTPUT_BATCH_INTERVAL_MS)
    assert.equal(sent.map((message) => message.data).join(''), 'abcdefghijk')
    let expected = 0
    for (const message of sent) {
      assert.equal(message.offset, expected)
      expected += message.data.length
    }
  })

  it('flushes what is waiting for an exit, and sends nothing when nothing waits', () => {
    const { clock, sent, batcher } = batcherUnderTest()
    batcher.push('a', 0)
    batcher.push('b', 1)
    assert.equal(sent.length, 1)
    batcher.flush()
    assert.deepEqual(
      sent.map((message) => message.data),
      ['a', 'b'],
    )
    batcher.flush()
    clock.advance(100)
    assert.equal(sent.length, 2)
  })

  it('drops what is waiting when the pane goes away', () => {
    const { clock, sent, batcher } = batcherUnderTest()
    batcher.push('a', 0)
    batcher.push('b', 1)
    batcher.dispose()
    clock.advance(100)
    assert.deepEqual(
      sent.map((message) => message.data),
      ['a'],
    )
  })
})

describe('scrollback', () => {
  it('returns everything while under the bound', () => {
    const scrollback = createScrollback(100)
    scrollback.append('hello ')
    scrollback.append('world')
    assert.equal(scrollback.read(), 'hello world')
    assert.equal(scrollback.endOffset, 11)
  })

  it('never returns more than the bound, and counts everything it was given', () => {
    const scrollback = createScrollback(1000)
    let total = 0
    for (let line = 0; line < 5000; line += 1) {
      const text = `line ${line}\r\n`
      scrollback.append(text)
      total += text.length
      if (line % 500 === 0) assert.ok(scrollback.read().length <= 1000)
    }
    const kept = scrollback.read()
    assert.ok(kept.length <= 1000)
    assert.ok(kept.length > 900, 'keeps close to the bound, not a fraction of it')
    assert.equal(scrollback.endOffset, total)
    assert.ok(kept.endsWith('line 4999\r\n'), 'keeps the newest output')
  })

  it('starts a trimmed replay at a line, not in the middle of one', () => {
    const scrollback = createScrollback(64)
    for (let line = 0; line < 40; line += 1) scrollback.append(`row-${line}\r\n`)
    assert.match(scrollback.read(), /^row-\d+\r\n/)
  })

  it('holds one huge chunk to the bound too', () => {
    const scrollback = createScrollback(50)
    scrollback.append('x'.repeat(10_000))
    assert.equal(scrollback.read().length, 50)
    assert.equal(scrollback.endOffset, 10_000)
  })

  it('does not start on half a character when it has to cut one', () => {
    // The cut lands between the two code units of the emoji; its second half is not kept alone.
    const scrollback = createScrollback(2)
    scrollback.append('a😀b')
    assert.equal(scrollback.read(), 'b')
  })

  it('forgets its contents on clear but keeps counting from where it was', () => {
    const scrollback = createScrollback(100)
    scrollback.append('before')
    scrollback.clear()
    assert.equal(scrollback.read(), '')
    scrollback.append('after')
    assert.equal(scrollback.read(), 'after')
    assert.equal(scrollback.endOffset, 11)
  })
})

describe('flow control', () => {
  function flowUnderTest() {
    const calls: string[] = []
    const flow = createFlowControl({
      highWater: 100,
      lowWater: 20,
      pause: () => calls.push('pause'),
      resume: () => calls.push('resume'),
    })
    return { calls, flow }
  }

  it('pauses the shell once the window is too far behind, and only once', () => {
    const { calls, flow } = flowUnderTest()
    flow.sent(60)
    assert.deepEqual(calls, [])
    flow.sent(60)
    flow.sent(60)
    assert.deepEqual(calls, ['pause'])
  })

  it('resumes when the window has caught up to the low mark', () => {
    const { calls, flow } = flowUnderTest()
    flow.sent(150)
    flow.acked(100)
    assert.deepEqual(calls, ['pause'], 'still 50 behind')
    flow.acked(40)
    assert.deepEqual(calls, ['pause', 'resume'])
  })

  it('lets the shell run again when nothing is drawing any more', () => {
    const { calls, flow } = flowUnderTest()
    flow.sent(500)
    flow.reset()
    assert.deepEqual(calls, ['pause', 'resume'])
    flow.sent(60)
    assert.deepEqual(calls, ['pause', 'resume'], 'counts from zero after a reset')
  })

  it('cannot be confused by a confirmation for more than was sent', () => {
    const { calls, flow } = flowUnderTest()
    flow.acked(1_000_000)
    flow.acked(-5)
    flow.sent(101)
    assert.deepEqual(calls, ['pause'])
  })
})

describe('reading where a shell is', () => {
  it('finds the folder a shell reports, ended by BEL or by ESC backslash', () => {
    const scanner = createCwdScanner('darwin')
    assert.equal(scanner.scan('\x1b]7;file://mac.local/Users/a/code\x07$ '), '/Users/a/code')
    assert.equal(scanner.scan('\x1b]7;file://mac.local/tmp/my%20dir\x1b\\'), '/tmp/my dir')
    assert.equal(scanner.scan('plain output\r\n'), null)
  })

  it('finds a report split across chunks, even inside its first bytes', () => {
    const scanner = createCwdScanner('linux')
    assert.equal(scanner.scan('ls\r\n\x1b'), null)
    assert.equal(scanner.scan(']7;file://h/home'), null)
    assert.equal(scanner.scan('/a/src\x07'), '/home/a/src')
  })

  it('reports the last folder when a chunk holds several', () => {
    const scanner = createCwdScanner('linux')
    assert.equal(scanner.scan('\x1b]7;file://h/a\x07\x1b]7;file://h/b\x07'), '/b')
  })

  it('ignores a report that never ends, and anything that is not a file URL', () => {
    const scanner = createCwdScanner('linux')
    assert.equal(scanner.scan(`\x1b]7;file://h/${'x'.repeat(5000)}`), null)
    assert.equal(scanner.scan('\x07'), null, 'the oversized start was not carried over')
    assert.equal(scanner.scan('\x1b]7;https://h/a\x07'), null)
    assert.equal(scanner.scan('\x1b]7;file://h/bad%zz\x07'), null)
    assert.equal(pathFromFileUrl('file://h/a\nb', 'linux'), null)
  })

  it('reads a Windows drive path from a file URL', () => {
    assert.equal(pathFromFileUrl('file:///C:/Users/a/code', 'win32'), 'C:\\Users\\a\\code')
    assert.equal(pathFromFileUrl('file://h/Users/a', 'win32'), null)
  })

  it('reads the folder out of lsof’s field output', () => {
    assert.equal(parseLsofCwd('p4242\nfcwd\nn/Users/a/code/api\n'), '/Users/a/code/api')
    assert.equal(parseLsofCwd('p4242\n'), null)
    assert.equal(parseLsofCwd(''), null)
  })

  it('names the foreground program without its folder, its dash or its .exe', () => {
    assert.equal(foregroundProcessName('/usr/bin/vim', 'linux'), 'vim')
    assert.equal(foregroundProcessName('-zsh', 'darwin'), 'zsh')
    assert.equal(foregroundProcessName('C:\\Windows\\System32\\cmd.exe', 'win32'), 'cmd')
    assert.equal(foregroundProcessName('', 'darwin'), null)
    assert.equal(foregroundProcessName(null, 'darwin'), null)
    assert.equal(foregroundProcessName('a\x1b[31m', 'darwin'), null)
  })
})
