import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const SRC = '../../../apps/desktop/src/renderer'
const { parseInline, parseMarkdown, safeHref } = await import(`${SRC}/lib/markdown.ts`)

describe('parseMarkdown', () => {
  it('reads headings, paragraphs, lists and a rule', () => {
    const blocks = parseMarkdown('# Title\n\nOne\ntwo.\n\n- a\n- b\n\n1. x\n2. y\n\n---')
    assert.deepEqual(
      blocks.map((block: { kind: string }) => block.kind),
      ['heading', 'paragraph', 'list', 'list', 'rule'],
    )
    assert.equal(blocks[2].ordered, false)
    assert.equal(blocks[3].ordered, true)
    assert.equal(blocks[3].items.length, 2)
  })

  it('keeps a fenced block verbatim, with its language, even when it is cut off', () => {
    const closed = parseMarkdown('```ts\nconst a = 1\n# not a heading\n```\nafter')
    assert.equal(closed[0].kind, 'code')
    assert.equal(closed[0].language, 'ts')
    assert.equal(closed[0].text, 'const a = 1\n# not a heading')
    assert.equal(closed[1].kind, 'paragraph')
    const open = parseMarkdown('```py\nprint(1)')
    assert.equal(open[0].text, 'print(1)')
  })

  it('joins wrapped lines into one paragraph and carries an indented line on its list item', () => {
    const [paragraph] = parseMarkdown('first line\nsecond line')
    assert.equal(paragraph.inline[0].text, 'first line second line')
    const [list] = parseMarkdown('- item\n  more of it\n- next')
    assert.equal(list.items.length, 2)
  })
})

describe('parseInline', () => {
  it('reads code, bold, italic and links', () => {
    const nodes = parseInline('Use `npm test`, **now**, *soon* and [docs](https://example.com/a).')
    const kinds = nodes.map((node: { kind: string }) => node.kind)
    assert.ok(kinds.includes('code') && kinds.includes('bold') && kinds.includes('italic'))
    const link = nodes.find((node: { kind: string }) => node.kind === 'link')
    assert.equal(link.href, 'https://example.com/a')
  })

  it('draws only web links as links, so a script or file link stays text', () => {
    assert.equal(safeHref('javascript:alert(1)'), null)
    assert.equal(safeHref('file:///etc/passwd'), null)
    assert.equal(safeHref('https://example.com'), 'https://example.com/')
    const [node] = parseInline('[click](javascript:alert(1))')
    assert.equal(node.kind, 'text')
  })

  it('leaves markup it cannot close as plain text and never emits HTML', () => {
    const nodes = parseInline('a ** b <script>alert(1)</script> *')
    assert.ok(nodes.every((node: { kind: string }) => node.kind === 'text'))
  })
})
