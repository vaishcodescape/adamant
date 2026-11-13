/** The markdown an agent reply uses, parsed into blocks a component can draw. No HTML passes through. */

export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'bold'; readonly children: readonly Inline[] }
  | { readonly kind: 'italic'; readonly children: readonly Inline[] }
  | { readonly kind: 'link'; readonly href: string; readonly children: readonly Inline[] }

export type Block =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3 | 4; readonly inline: readonly Inline[] }
  | { readonly kind: 'paragraph'; readonly inline: readonly Inline[] }
  | {
      readonly kind: 'list'
      readonly ordered: boolean
      readonly items: readonly (readonly Inline[])[]
    }
  | { readonly kind: 'quote'; readonly inline: readonly Inline[] }
  | { readonly kind: 'code'; readonly language: string; readonly text: string }
  | { readonly kind: 'rule' }

const FENCE = /^\s*```\s*([\w+#.-]*)\s*$/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const BULLET = /^\s*[-*+]\s+(.*)$/
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/
const QUOTE = /^\s*>\s?(.*)$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/

/** Only web links are drawn as links; anything else (javascript:, file:) stays plain text. */
export function safeHref(href: string): string | null {
  try {
    const url = new URL(href)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

const INLINE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*\s][\s\S]*?)\*\*|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|(?<![\w_])_([^_\s][^_]*?)_(?![\w_])|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])/g

export function parseInline(source: string): Inline[] {
  const out: Inline[] = []
  let last = 0
  for (const match of source.matchAll(INLINE)) {
    const at = match.index
    if (at > last) out.push({ kind: 'text', text: source.slice(last, at) })
    const [, , code, bold, star, underscore, label, href, bare] = match
    if (code !== undefined) out.push({ kind: 'code', text: code.trim() })
    else if (bold !== undefined) out.push({ kind: 'bold', children: parseInline(bold) })
    else if (star !== undefined || underscore !== undefined) {
      out.push({ kind: 'italic', children: parseInline(star ?? underscore ?? '') })
    } else if (label !== undefined && href !== undefined) {
      const safe = safeHref(href)
      if (safe === null) out.push({ kind: 'text', text: match[0] })
      else out.push({ kind: 'link', href: safe, children: parseInline(label) })
    } else if (bare !== undefined) {
      const safe = safeHref(bare)
      out.push(
        safe === null
          ? { kind: 'text', text: bare }
          : { kind: 'link', href: safe, children: [{ kind: 'text', text: bare }] },
      )
    }
    last = at + match[0].length
  }
  if (last < source.length) out.push({ kind: 'text', text: source.slice(last) })
  return out
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flush = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: 'paragraph', inline: parseInline(paragraph.join(' ')) })
      paragraph = []
    }
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      // An unterminated fence (the reply was cut off) runs to the end instead of vanishing.
      for (i += 1; i < lines.length && !FENCE.test(lines[i] ?? ''); i += 1)
        body.push(lines[i] ?? '')
      blocks.push({ kind: 'code', language: fence[1] ?? '', text: body.join('\n') })
      continue
    }
    if (line.trim() === '') {
      flush()
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      const level = Math.min(heading[1]?.length ?? 1, 4) as 1 | 2 | 3 | 4
      blocks.push({ kind: 'heading', level, inline: parseInline(heading[2] ?? '') })
      continue
    }
    if (RULE.test(line)) {
      flush()
      blocks.push({ kind: 'rule' })
      continue
    }
    const bullet = BULLET.exec(line)
    const numbered = bullet ? null : NUMBERED.exec(line)
    if (bullet || numbered) {
      flush()
      const ordered = numbered !== null
      const items: Inline[][] = []
      for (; i < lines.length; i += 1) {
        const item = (ordered ? NUMBERED : BULLET).exec(lines[i] ?? '')
        if (!item) {
          // An indented line carries on the item above it.
          const more = /^\s{2,}\S/.test(lines[i] ?? '') && items.length > 0
          if (!more) break
          const previous = items.pop() ?? []
          items.push([...previous, { kind: 'text', text: ` ${(lines[i] ?? '').trim()}` }])
          continue
        }
        items.push(parseInline(item[1] ?? ''))
      }
      i -= 1
      blocks.push({ kind: 'list', ordered, items })
      continue
    }
    const quote = QUOTE.exec(line)
    if (quote) {
      flush()
      const body: string[] = []
      for (; i < lines.length; i += 1) {
        const next = QUOTE.exec(lines[i] ?? '')
        if (!next) break
        body.push(next[1] ?? '')
      }
      i -= 1
      blocks.push({ kind: 'quote', inline: parseInline(body.join(' ')) })
      continue
    }
    paragraph.push(line.trim())
  }
  flush()
  return blocks
}
