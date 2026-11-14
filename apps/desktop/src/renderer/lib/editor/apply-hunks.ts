// Applies chosen hunks of a unified diff to a file's current text, matching each by its context
// rather than trusting its line numbers. An agent's patch is made against a snapshot of HEAD,
// and the person may have edited the file since, so a hunk is looked for where it says it
// belongs and then, nearest first, anywhere else it fits exactly. A hunk that fits nowhere is
// reported, never forced. No DOM and no imports, so node:test loads it as it is.

export interface PatchLine {
  readonly kind: 'context' | 'add' | 'del' | 'meta'
  readonly text: string
}

export interface PatchHunk {
  /** 1-based line the hunk starts at in the old file; for a hunk that removes nothing, the line after which it inserts. */
  readonly oldStart: number
  readonly lines: ReadonlyArray<PatchLine>
}

export interface HunkApplyResult {
  readonly text: string
  /** Indexes into the hunk list, in order. */
  readonly applied: ReadonlyArray<number>
  /** Chosen hunks whose lines were not found where they could go. */
  readonly failed: ReadonlyArray<number>
}

const stripCr = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line)

/** Whether most lines of the text end in CRLF, so added lines should too. */
function usesCrlf(lines: readonly string[]): boolean {
  let crlf = 0
  for (const line of lines) if (line.endsWith('\r')) crlf += 1
  return crlf * 2 > lines.length
}

function fitsAt(lines: readonly string[], before: readonly string[], at: number): boolean {
  if (at < 0 || at + before.length > lines.length) return false
  for (let index = 0; index < before.length; index += 1) {
    if (stripCr(lines[at + index] ?? '') !== before[index]) return false
  }
  return true
}

/** The nearest line at or after `floor` where `before` fits, searching out from `expected`. */
function locate(
  lines: readonly string[],
  before: readonly string[],
  expected: number,
  floor: number,
): number | null {
  const span = Math.max(expected - floor, lines.length - expected) + 1
  for (let distance = 0; distance <= span; distance += 1) {
    for (const at of distance === 0 ? [expected] : [expected - distance, expected + distance]) {
      if (at >= floor && fitsAt(lines, before, at)) return at
    }
  }
  return null
}

/**
 * Applies the hunks whose indexes are in `chosen` (all of them when it is omitted), in order.
 * Each later hunk is searched for only below the one before it, so hunks never overlap.
 */
export function applyHunks(
  text: string,
  hunks: ReadonlyArray<PatchHunk>,
  chosen?: ReadonlySet<number>,
): HunkApplyResult {
  const lines = text.split('\n')
  const crlf = usesCrlf(lines)
  const applied: number[] = []
  const failed: number[] = []
  // How far the file has moved against the patch's numbering: earlier hunks' growth and drift.
  let shift = 0
  let floor = 0
  hunks.forEach((hunk, index) => {
    if (chosen !== undefined && !chosen.has(index)) return
    const before: string[] = []
    for (const line of hunk.lines) {
      if (line.kind === 'context' || line.kind === 'del') before.push(stripCr(line.text))
    }
    // A hunk that removes nothing inserts after line `oldStart`; any other starts on it.
    const expected = Math.max((before.length === 0 ? hunk.oldStart : hunk.oldStart - 1) + shift, 0)
    const at =
      before.length === 0
        ? Math.min(Math.max(expected, floor), lines.length)
        : locate(lines, before, expected, floor)
    if (at === null) {
      failed.push(index)
      return
    }
    // Kept lines stay as the file spells them; added lines take the file's line ending.
    const inserted: string[] = []
    let cursor = at
    for (const line of hunk.lines) {
      if (line.kind === 'context') {
        inserted.push(lines[cursor] ?? line.text)
        cursor += 1
      } else if (line.kind === 'del') {
        cursor += 1
      } else if (line.kind === 'add') {
        inserted.push(crlf && !line.text.endsWith('\r') ? `${line.text}\r` : line.text)
      }
    }
    lines.splice(at, before.length, ...inserted)
    shift += at - expected + inserted.length - before.length
    floor = at + inserted.length
    applied.push(index)
  })
  return { text: lines.join('\n'), applied, failed }
}
