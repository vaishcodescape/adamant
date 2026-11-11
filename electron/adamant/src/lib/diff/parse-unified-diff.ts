// A pure parser for the unified diffs the API returns as `latestPatch.diff`: git's format, with
// or without the `diff --git` preamble. No DOM and no imports, so node:test loads it as it is.

export type DiffLineKind = 'context' | 'add' | 'del' | 'meta'

export interface DiffLine {
  readonly kind: DiffLineKind
  /** The line without its leading marker. */
  readonly text: string
  /** Line number in the old file; null where the line does not exist there. */
  readonly oldNumber: number | null
  /** Line number in the new file; null where the line does not exist there. */
  readonly newNumber: number | null
}

export interface DiffHunk {
  /** The `@@ -a,b +c,d @@ section` line as it was written. */
  readonly header: string
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  /** What follows the second `@@`, usually the enclosing function. */
  readonly section: string
  readonly lines: ReadonlyArray<DiffLine>
}

export type DiffFileStatus = 'added' | 'deleted' | 'renamed' | 'modified'

export interface DiffFile {
  /** The path after the patch, or the old path of a deleted file. Empty when the diff names none. */
  readonly path: string
  /** Where the file was, when the patch moved it. */
  readonly previousPath: string | null
  readonly status: DiffFileStatus
  readonly binary: boolean
  readonly additions: number
  readonly deletions: number
  readonly hunks: ReadonlyArray<DiffHunk>
}

interface HunkDraft {
  readonly header: string
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly section: string
  readonly lines: DiffLine[]
  oldNumber: number
  newNumber: number
  /** Lines the header promised and the body has not yet supplied. */
  oldLeft: number
  newLeft: number
}

interface FileDraft {
  oldPath: string | null
  newPath: string | null
  /** A `---` and `+++` pair has named this file, so the next pair starts another one. */
  named: boolean
  added: boolean
  deleted: boolean
  renamed: boolean
  binary: boolean
  additions: number
  deletions: number
  readonly hunks: HunkDraft[]
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/
const DEV_NULL = '/dev/null'
// `a/` and `b/` by default; the others are git's `diff.mnemonicPrefix` pairs.
const SIDE_PREFIX = /^[abciow]\//
const OCTAL_ESCAPE = /^[0-7]{3}$/

function newFile(): FileDraft {
  return {
    oldPath: null,
    newPath: null,
    named: false,
    added: false,
    deleted: false,
    renamed: false,
    binary: false,
    additions: 0,
    deletions: 0,
    hunks: [],
  }
}

/** Git quotes a path with unusual bytes as a C string: `"a/caf\303\251.txt"`. */
function unquote(path: string): string {
  if (!(path.length >= 2 && path.startsWith('"') && path.endsWith('"'))) return path
  const bytes: number[] = []
  const inner = path.slice(1, -1)
  const encoder = new TextEncoder()
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner.charAt(index)
    if (char !== '\\') {
      bytes.push(...encoder.encode(char))
      continue
    }
    const octal = inner.slice(index + 1, index + 4)
    if (OCTAL_ESCAPE.test(octal)) {
      bytes.push(Number.parseInt(octal, 8))
      index += 3
      continue
    }
    const escaped = inner.charAt(index + 1)
    const literal = escaped === 't' ? '\t' : escaped === 'n' ? '\n' : escaped
    bytes.push(...encoder.encode(literal))
    index += 1
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

/** What a `--- ` or `+++ ` line names, without its timestamp or quotes. */
function rawHeaderPath(line: string): string {
  return unquote((line.slice(4).split('\t')[0] ?? '').trim())
}

function headerPath(line: string): string {
  const raw = rawHeaderPath(line)
  return raw === DEV_NULL ? raw : raw.replace(SIDE_PREFIX, '')
}

/** Whether a `--- ` or `+++ ` line names a path the way git writes one. */
function looksLikeHeaderPath(line: string): boolean {
  const raw = rawHeaderPath(line)
  return raw === DEV_NULL || SIDE_PREFIX.test(raw)
}

function isFileHeaderPair(line: string | undefined, next: string | undefined): boolean {
  return (
    line !== undefined && next !== undefined && line.startsWith('--- ') && next.startsWith('+++ ')
  )
}

/** Both paths of `diff --git a/x b/y`, for the files that carry no `---` and `+++` lines. */
function gitHeaderPaths(line: string): { oldPath: string; newPath: string } | null {
  const rest = line.slice('diff --git '.length)
  // Unrenamed, the two halves are the same path, which settles a path with spaces in it.
  const half = (rest.length - 1) / 2
  if (Number.isInteger(half) && rest.charAt(half) === ' ') {
    const first = unquote(rest.slice(0, half)).replace(SIDE_PREFIX, '')
    const second = unquote(rest.slice(half + 1)).replace(SIDE_PREFIX, '')
    if (first === second) return { oldPath: first, newPath: second }
  }
  const split = /^(\S+) (\S+)$/.exec(rest)
  const first = split?.[1]
  const second = split?.[2]
  if (first === undefined || second === undefined) return null
  return {
    oldPath: unquote(first).replace(SIDE_PREFIX, ''),
    newPath: unquote(second).replace(SIDE_PREFIX, ''),
  }
}

function finishFile(draft: FileDraft): DiffFile | null {
  const oldPath = draft.oldPath === DEV_NULL ? null : draft.oldPath
  const newPath = draft.newPath === DEV_NULL ? null : draft.newPath
  if (oldPath === null && newPath === null && draft.hunks.length === 0 && !draft.binary) return null
  const deleted = draft.deleted || (draft.newPath === DEV_NULL && oldPath !== null)
  const added = !deleted && (draft.added || (draft.oldPath === DEV_NULL && newPath !== null))
  const moved = oldPath !== null && newPath !== null && oldPath !== newPath
  const status: DiffFileStatus = deleted
    ? 'deleted'
    : added
      ? 'added'
      : draft.renamed || moved
        ? 'renamed'
        : 'modified'
  return {
    path: (deleted ? oldPath : newPath) ?? oldPath ?? '',
    previousPath: status === 'renamed' && moved ? oldPath : null,
    status,
    binary: draft.binary,
    additions: draft.additions,
    deletions: draft.deletions,
    hunks: draft.hunks.map((hunk) => ({
      header: hunk.header,
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      section: hunk.section,
      lines: hunk.lines,
    })),
  }
}

function pushFinished(files: DiffFile[], draft: FileDraft | null): void {
  if (draft === null) return
  const finished = finishFile(draft)
  if (finished !== null) files.push(finished)
}

/** Whether the lines after a blank one still belong to the hunk the blank line sits in. */
function hunkContinuesAfter(lines: ReadonlyArray<string>, index: number): boolean {
  let cursor = index + 1
  while (cursor < lines.length && lines[cursor] === '') cursor += 1
  const line = lines[cursor]
  if (line === undefined) return false
  if (isFileHeaderPair(line, lines[cursor + 1])) return false
  return line.startsWith(' ') || line.startsWith('+') || line.startsWith('-')
}

/**
 * Splits a unified diff into files, hunks and numbered lines. Additions and deletions are
 * counted from the lines themselves, so a header never claims a count the patch does not hold,
 * and a hunk whose `@@` counts are wrong (a model wrote them) still keeps every line.
 * A diff cut short (the API truncates at a line boundary) parses up to where it stops.
 */
export function parseUnifiedDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = []
  if (diff.trim() === '') return files
  const lines = diff.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')

  let file: FileDraft | null = null
  let hunk: HunkDraft | null = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const next = lines[index + 1]
    const hunkSatisfied = hunk === null || (hunk.oldLeft <= 0 && hunk.newLeft <= 0)

    if (line.startsWith('diff --git ')) {
      pushFinished(files, file)
      file = newFile()
      hunk = null
      const paths = gitHeaderPaths(line)
      if (paths !== null) {
        file.oldPath = paths.oldPath
        file.newPath = paths.newPath
      }
      continue
    }

    // A removed line can itself read `--- x` (a deleted SQL comment, say). Only a `---` that a
    // `+++` follows is a file header, and inside a hunk only once the hunk has had the lines
    // its header promised, or when both lines name paths the way git does.
    if (
      isFileHeaderPair(line, next) &&
      (hunkSatisfied || (looksLikeHeaderPath(line) && looksLikeHeaderPath(next ?? '')))
    ) {
      // `diff --git` already opened this file; without it, the pair is where a file starts.
      if (file === null || file.named || file.hunks.length > 0) {
        pushFinished(files, file)
        file = newFile()
      }
      hunk = null
      file.named = true
      file.oldPath = headerPath(line)
      file.newPath = headerPath(next ?? '')
      index += 1
      continue
    }

    const header = HUNK_HEADER.exec(line)
    if (header !== null) {
      if (file === null) file = newFile()
      const oldStart = Number(header[1] ?? 1)
      const newStart = Number(header[3] ?? 1)
      const oldLines = header[2] === undefined ? 1 : Number(header[2])
      const newLines = header[4] === undefined ? 1 : Number(header[4])
      hunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        section: header[5] ?? '',
        lines: [],
        oldNumber: oldStart,
        newNumber: newStart,
        oldLeft: oldLines,
        newLeft: newLines,
      }
      file.hunks.push(hunk)
      continue
    }

    if (hunk !== null && file !== null) {
      // The `-- ` that ends a mailed patch is a signature, not a deleted line.
      const signature = hunkSatisfied && line === '-- '
      if (line.startsWith('+')) {
        hunk.lines.push({
          kind: 'add',
          text: line.slice(1),
          oldNumber: null,
          newNumber: hunk.newNumber,
        })
        hunk.newNumber += 1
        hunk.newLeft -= 1
        file.additions += 1
        continue
      }
      if (line.startsWith('-') && !signature) {
        hunk.lines.push({
          kind: 'del',
          text: line.slice(1),
          oldNumber: hunk.oldNumber,
          newNumber: null,
        })
        hunk.oldNumber += 1
        hunk.oldLeft -= 1
        file.deletions += 1
        continue
      }
      // An empty line is a blank context line whose single space an editor or a mail client
      // stripped. It ends the hunk only when the header expects no more context and nothing
      // of the hunk follows.
      const blankContext =
        line === '' && ((hunk.oldLeft > 0 && hunk.newLeft > 0) || hunkContinuesAfter(lines, index))
      if (line.startsWith(' ') || blankContext) {
        hunk.lines.push({
          kind: 'context',
          text: line.slice(1),
          oldNumber: hunk.oldNumber,
          newNumber: hunk.newNumber,
        })
        hunk.oldNumber += 1
        hunk.newNumber += 1
        hunk.oldLeft -= 1
        hunk.newLeft -= 1
        continue
      }
      if (line.startsWith('\\')) {
        hunk.lines.push({ kind: 'meta', text: line, oldNumber: null, newNumber: null })
        continue
      }
      hunk = null
    }

    if (file === null) continue
    if (line.startsWith('new file mode')) file.added = true
    else if (line.startsWith('deleted file mode')) file.deleted = true
    else if (line.startsWith('rename from ')) {
      file.renamed = true
      file.oldPath = unquote(line.slice('rename from '.length))
    } else if (line.startsWith('rename to ')) {
      file.renamed = true
      file.newPath = unquote(line.slice('rename to '.length))
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      file.binary = true
    }
  }
  pushFinished(files, file)
  return files
}
