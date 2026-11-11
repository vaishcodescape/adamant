export type DiffLineKind = 'add' | 'del' | 'hunk' | 'meta' | 'normal'

export interface DiffLine {
  kind: DiffLineKind
  text: string
  /** Line number in the old file, when the line exists there. */
  oldNo?: number
  /** Line number in the new file, when the line exists there. */
  newNo?: number
}

export interface DiffFile {
  path: string
  lines: DiffLine[]
  added: number
  removed: number
}

function classify(line: string): DiffLine {
  if (line.startsWith('\\')) return { kind: 'meta', text: line }
  if (line.startsWith('@@')) return { kind: 'hunk', text: line }
  if (line.startsWith('+')) return { kind: 'add', text: line.slice(1) }
  if (line.startsWith('-')) return { kind: 'del', text: line.slice(1) }
  return { kind: 'normal', text: line.startsWith(' ') ? line.slice(1) : line }
}

/** `+++ b/path` names the file after the patch; `/dev/null` means it was deleted. */
function pathFrom(header: string): string {
  const raw = header.slice(4).trim().split('\t')[0] ?? ''
  return raw.replace(/^[ab]\//, '')
}

/**
 * Splits a unified diff into files and counts its lines, so the header never
 * claims a file name or a +/- count the patch does not contain.
 */
export function parseUnifiedDiff(patch: string): DiffFile[] {
  const files: DiffFile[] = []
  if (patch.trim() === '') return files
  let current: DiffFile | null = null
  let oldPath = ''
  let oldNo = 0
  let newNo = 0

  const rawLines = patch.replace(/\n$/, '').split('\n')
  for (const [index, raw] of rawLines.entries()) {
    if (raw.startsWith('diff --git')) continue
    // A removed line can itself start with "-- " (an SQL comment, say); only a
    // "---" followed by "+++" is a file header.
    if (raw.startsWith('--- ') && rawLines[index + 1]?.startsWith('+++ ')) {
      oldPath = pathFrom(raw)
      continue
    }
    if (raw.startsWith('+++ ') && rawLines[index - 1]?.startsWith('--- ')) {
      const newPath = pathFrom(raw)
      current = {
        path: newPath === '/dev/null' ? oldPath : newPath,
        lines: [],
        added: 0,
        removed: 0,
      }
      files.push(current)
      continue
    }
    if (!current) {
      current = { path: 'patch', lines: [], added: 0, removed: 0 }
      files.push(current)
    }
    const line = classify(raw)
    if (line.kind === 'hunk') {
      const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw)
      oldNo = Number(start?.[1] ?? 1)
      newNo = Number(start?.[2] ?? 1)
    } else if (line.kind === 'add') {
      current.added += 1
      line.newNo = newNo++
    } else if (line.kind === 'del') {
      current.removed += 1
      line.oldNo = oldNo++
    } else if (line.kind === 'normal') {
      line.oldNo = oldNo++
      line.newNo = newNo++
    }
    current.lines.push(line)
  }

  return files
}

export interface SplitRow {
  left: DiffLine | null
  right: DiffLine | null
}

/** Pairs removed lines with the added lines that replace them. */
export function toSplitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let dels: DiffLine[] = []
  let adds: DiffLine[] = []

  const flush = () => {
    const n = Math.max(dels.length, adds.length)
    for (let i = 0; i < n; i++) rows.push({ left: dels[i] ?? null, right: adds[i] ?? null })
    dels = []
    adds = []
  }

  for (const line of lines) {
    if (line.kind === 'del') {
      if (adds.length > 0) flush()
      dels.push(line)
    } else if (line.kind === 'add') {
      adds.push(line)
    } else {
      flush()
      rows.push({ left: line, right: line })
    }
  }
  flush()
  return rows
}
