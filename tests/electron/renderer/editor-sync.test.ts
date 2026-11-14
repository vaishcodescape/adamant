import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { diffLines, mergeText } = await import(`${SRC}/lib/editor/text-merge.ts`)
const { applyHunks } = await import(`${SRC}/lib/editor/apply-hunks.ts`)
const { parseUnifiedDiff } = await import(`${SRC}/lib/diff/parse-unified-diff.ts`)

const lines = (count: number, prefix = 'line'): string =>
  Array.from({ length: count }, (_, index) => `${prefix} ${String(index + 1)}`).join('\n') + '\n'

function replaceLine(text: string, number: number, value: string): string {
  const parts = text.split('\n')
  parts[number - 1] = value
  return parts.join('\n')
}

describe('diffLines', () => {
  it('finds no change between equal lists', () => {
    assert.deepEqual(diffLines(['a', 'b'], ['a', 'b']), [])
  })

  it('finds an insertion, a deletion and a replacement', () => {
    assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'x', 'b', 'c']), [
      { aStart: 1, aEnd: 1, bStart: 1, bEnd: 2 },
    ])
    assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'c']), [
      { aStart: 1, aEnd: 2, bStart: 1, bEnd: 1 },
    ])
    assert.deepEqual(diffLines(['a', 'b', 'c', 'd', 'e'], ['a', 'B', 'c', 'D', 'e']), [
      { aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 },
      { aStart: 3, aEnd: 4, bStart: 3, bEnd: 4 },
    ])
  })

  it('handles empty sides', () => {
    assert.deepEqual(diffLines([], ['a']), [{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }])
    assert.deepEqual(diffLines(['a'], []), [{ aStart: 0, aEnd: 1, bStart: 0, bEnd: 0 }])
  })
})

describe('mergeText', () => {
  const base = lines(40)

  it('keeps both sides when they edit separate places', () => {
    const mine = replaceLine(base, 3, 'mine edited 3')
    const theirs = replaceLine(base, 30, 'agent edited 30')
    const result = mergeText(base, mine, theirs)
    assert.equal(result.clean, true)
    assert.equal(result.text, replaceLine(mine, 30, 'agent edited 30'))
  })

  it('keeps an insertion on one side and a deletion on the other', () => {
    const mine = base.replace('line 5\n', 'line 5\nnew after 5\n')
    const theirs = base.replace('line 20\n', '')
    const result = mergeText(base, mine, theirs)
    assert.equal(result.clean, true)
    assert.equal(result.text, mine.replace('line 20\n', ''))
  })

  it('accepts the same change made on both sides', () => {
    const both = replaceLine(base, 10, 'same fix')
    const mine = replaceLine(both, 2, 'mine only')
    assert.deepEqual(mergeText(base, mine, both), { clean: true, text: mine })
  })

  it('refuses to merge different edits of the same line', () => {
    const mine = replaceLine(base, 10, 'mine')
    const theirs = replaceLine(base, 10, 'theirs')
    assert.deepEqual(mergeText(base, mine, theirs), { clean: false, conflicts: 1 })
  })

  it('treats edits to neighbouring lines as a conflict', () => {
    const mine = replaceLine(base, 10, 'mine')
    const theirs = replaceLine(base, 11, 'theirs')
    assert.equal(mergeText(base, mine, theirs).clean, false)
  })

  it('round-trips CRLF text', () => {
    const crlf = 'a\r\nb\r\nc\r\nd\r\ne\r\n'
    const mine = crlf.replace('a\r\n', 'A\r\n')
    const theirs = crlf.replace('e\r\n', 'E\r\n')
    assert.deepEqual(mergeText(crlf, mine, theirs), {
      clean: true,
      text: 'A\r\nb\r\nc\r\nd\r\nE\r\n',
    })
  })
})

const PATCH = [
  'diff --git a/src/app.ts b/src/app.ts',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -2,3 +2,3 @@',
  ' line 2',
  '-line 3',
  '+line three',
  ' line 4',
  '@@ -20,3 +20,4 @@',
  ' line 20',
  ' line 21',
  '+inserted after 21',
  ' line 22',
  '',
].join('\n')

describe('applyHunks', () => {
  const hunks = parseUnifiedDiff(PATCH)[0].hunks

  it('applies every hunk to the text the patch was made from', () => {
    const result = applyHunks(lines(30), hunks)
    assert.deepEqual(result.applied, [0, 1])
    assert.deepEqual(result.failed, [])
    const expected = lines(30)
      .replace('line 3\n', 'line three\n')
      .replace('line 21\n', 'line 21\ninserted after 21\n')
    assert.equal(result.text, expected)
  })

  it('applies only the chosen hunks', () => {
    const result = applyHunks(lines(30), hunks, new Set([1]))
    assert.deepEqual(result.applied, [1])
    assert.equal(result.text, lines(30).replace('line 21\n', 'line 21\ninserted after 21\n'))
  })

  it('finds a hunk the person moved by editing above it', () => {
    const edited = 'header one\nheader two\nheader three\n' + lines(30)
    const result = applyHunks(edited, hunks)
    assert.deepEqual(result.failed, [])
    assert.ok(result.text.includes('line three\n'))
    assert.ok(result.text.includes('line 21\ninserted after 21\nline 22'))
    assert.ok(result.text.startsWith('header one\n'))
  })

  it('reports a hunk whose lines the person changed, and still applies the rest', () => {
    const edited = replaceLine(lines(30), 3, 'my own line 3')
    const result = applyHunks(edited, hunks)
    assert.deepEqual(result.applied, [1])
    assert.deepEqual(result.failed, [0])
    assert.ok(result.text.includes('my own line 3'))
  })

  it('keeps CRLF line endings for kept and added lines', () => {
    const crlf = lines(30).replaceAll('\n', '\r\n')
    const result = applyHunks(crlf, hunks)
    assert.deepEqual(result.failed, [])
    assert.ok(result.text.includes('line 21\r\ninserted after 21\r\nline 22\r\n'))
    assert.ok(!/[^\r]\n/.test(result.text))
  })

  it('creates the content of a new file', () => {
    const added = parseUnifiedDiff(
      [
        'diff --git a/new.ts b/new.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.ts',
        '@@ -0,0 +1,2 @@',
        '+export const a = 1',
        '+export const b = 2',
        '',
      ].join('\n'),
    )[0]
    assert.equal(applyHunks('', added.hunks).text, 'export const a = 1\nexport const b = 2\n')
  })
})
