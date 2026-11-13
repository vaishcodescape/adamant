// Line diffs and a three-way merge for reconciling an editor buffer with a file that changed on
// disk underneath it. No DOM and no imports, so node:test loads it as it is.
//
// Lines are split on '\n' only, so a '\r' stays part of its line and CRLF files round-trip
// byte for byte. Every function here is conservative: when two sides touch the same or
// neighbouring lines differently, that is a conflict for the person to settle, never a guess.

/** A region where two line lists differ: `a[aStart, aEnd)` became `b[bStart, bEnd)`. */
export interface LineChange {
  readonly aStart: number
  readonly aEnd: number
  readonly bStart: number
  readonly bEnd: number
}

// Past this many single-line edits the two texts are treated as unrelated: the trace Myers
// keeps grows with the square of it, and a merge across that much churn would not be trusted.
const MAX_EDIT_DISTANCE = 1500

export function splitLines(text: string): string[] {
  return text.split('\n')
}

/**
 * The regions where `b` differs from `a`, in order, by Myers' algorithm after trimming the lines
 * both share at either end. Null when they differ by more than the edit limit.
 */
export function diffLines(a: readonly string[], b: readonly string[]): LineChange[] | null {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tail = 0
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1
  }
  const midA = a.slice(head, a.length - tail)
  const midB = b.slice(head, b.length - tail)
  const matches = myersMatches(midA, midB)
  if (matches === null) return null

  const changes: LineChange[] = []
  let prevA = 0
  let prevB = 0
  const close = (i: number, j: number): void => {
    if (i > prevA || j > prevB) {
      changes.push({ aStart: prevA + head, aEnd: i + head, bStart: prevB + head, bEnd: j + head })
    }
  }
  for (const [i, j] of matches) {
    close(i, j)
    prevA = i + 1
    prevB = j + 1
  }
  close(midA.length, midB.length)
  return changes
}

/** The pairs of equal lines on a shortest edit path, in order, or null past the edit limit. */
function myersMatches(a: readonly string[], b: readonly string[]): Array<[number, number]> | null {
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0) return []
  const max = n + m
  const offset = max
  const v = new Int32Array(2 * max + 2)
  const trace: Int32Array[] = []
  const limit = Math.min(max, MAX_EDIT_DISTANCE)
  for (let d = 0; d <= limit; d += 1) {
    const round = new Int32Array(2 * d + 1)
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0))
          ? (v[offset + k + 1] ?? 0)
          : (v[offset + k - 1] ?? 0) + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }
      v[offset + k] = x
      round[k + d] = x
      if (x >= n && y >= m) {
        trace.push(round)
        return backtrack(trace, n, m)
      }
    }
    trace.push(round)
  }
  return null
}

function backtrack(trace: readonly Int32Array[], n: number, m: number): Array<[number, number]> {
  const matches: Array<[number, number]> = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d > 0; d -= 1) {
    const previous = trace[d - 1]
    if (previous === undefined) break
    const at = (k: number): number => previous[k + d - 1] ?? 0
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const prevK = down ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    const startX = down ? prevX : prevX + 1
    const startY = down ? prevY + 1 : prevY
    for (let step = x - startX - 1; step >= 0; step -= 1) {
      matches.push([startX + step, startY + step])
    }
    x = prevX
    y = prevY
  }
  for (let step = x - 1; step >= 0; step -= 1) matches.push([step, step])
  return matches.reverse()
}

export type MergeResult =
  | { readonly clean: true; readonly text: string }
  | { readonly clean: false; readonly conflicts: number }

interface SidedChange extends LineChange {
  readonly side: 'mine' | 'theirs'
}

/**
 * Merges two edits of the same base: `mine` (the unsaved buffer) and `theirs` (what is on disk
 * now). Changes to separate parts of the file are both kept. Changes that overlap or touch are
 * kept only when both sides made the very same change; otherwise the merge is not clean and
 * says how many places clash, and nothing is merged.
 */
export function mergeText(base: string, mine: string, theirs: string): MergeResult {
  if (mine === theirs) return { clean: true, text: mine }
  if (base === mine) return { clean: true, text: theirs }
  if (base === theirs) return { clean: true, text: mine }
  const baseLines = splitLines(base)
  const mineLines = splitLines(mine)
  const theirLines = splitLines(theirs)
  const mineChanges = diffLines(baseLines, mineLines)
  const theirChanges = diffLines(baseLines, theirLines)
  if (mineChanges === null || theirChanges === null) return { clean: false, conflicts: 1 }

  const all: SidedChange[] = [
    ...mineChanges.map((change) => ({ ...change, side: 'mine' as const })),
    ...theirChanges.map((change) => ({ ...change, side: 'theirs' as const })),
  ].sort((left, right) => left.aStart - right.aStart || left.aEnd - right.aEnd)

  const out: string[] = []
  let cursor = 0
  let conflicts = 0
  let index = 0
  while (index < all.length) {
    const first = all[index]
    if (first === undefined) break
    const group: SidedChange[] = [first]
    let lo = first.aStart
    let hi = first.aEnd
    index += 1
    // Overlapping or touching changes form one region; touching counts, as it does for git.
    for (let next = all[index]; next !== undefined && next.aStart <= hi; next = all[index]) {
      group.push(next)
      lo = Math.min(lo, next.aStart)
      hi = Math.max(hi, next.aEnd)
      index += 1
    }
    for (let line = cursor; line < lo; line += 1) out.push(baseLines[line] ?? '')
    const mineRegion = project(mineChanges, mineLines, lo, hi)
    const theirRegion = project(theirChanges, theirLines, lo, hi)
    const sides = new Set(group.map((change) => change.side))
    if (sides.size === 1) {
      out.push(...(sides.has('mine') ? mineRegion : theirRegion))
    } else if (sameLines(mineRegion, theirRegion)) {
      out.push(...mineRegion)
    } else {
      conflicts += 1
    }
    cursor = hi
  }
  if (conflicts > 0) return { clean: false, conflicts }
  for (let line = cursor; line < baseLines.length; line += 1) out.push(baseLines[line] ?? '')
  return { clean: true, text: out.join('\n') }
}

/** What one side holds in place of base lines `[lo, hi)`, given that side's changes. */
function project(
  changes: readonly LineChange[],
  lines: readonly string[],
  lo: number,
  hi: number,
): string[] {
  let before = 0
  let within = 0
  for (const change of changes) {
    const delta = change.bEnd - change.bStart - (change.aEnd - change.aStart)
    if (change.aEnd <= lo && change.aStart < lo) before += delta
    else if (change.aStart >= lo && change.aEnd <= hi) within += delta
  }
  return lines.slice(lo + before, hi + before + within)
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index])
}
