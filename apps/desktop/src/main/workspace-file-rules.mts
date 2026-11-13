// `import type` only: the tests run this file without a bundler (see validate.mts).
import type { ChangeStatus, ChangedFile, DirectoryEntry, Worktree } from '@adamant/desktop-contract'

/**
 * The rules behind the workspace view's read-only file and git layer, kept free of Electron, the
 * filesystem and child processes so each one can be tested on its own. `workspace-files.ts` does
 * the fs and git side and reads nothing these functions have not already allowed.
 */

const MAX_PATH_LENGTH = 4096
const WINDOWS_DRIVE = /^[A-Za-z]:/

/**
 * A path inside a folder as git prints one: `/` between names, no leading slash. Returns its
 * names, or null for anything that could name something else: an absolute path, a drive, a
 * backslash, an empty name, `.` or `..`, or git's own directory, whose config can hold a
 * credential. Symbolic links are a separate check, made on the resolved path.
 */
export function relativePathSegments(value: unknown): string[] | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) return null
  if (value.includes('\0') || value.includes('\\')) return null
  if (value.startsWith('/') || WINDOWS_DRIVE.test(value)) return null
  const segments = value.split('/')
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') return null
    if (segment.toLowerCase() === '.git') return null
  }
  return segments
}

/** A directory argument: the empty string for the folder itself, else a path by the rule above. */
export function directorySegments(value: unknown): string[] | null {
  if (value === '') return []
  return relativePathSegments(value)
}

/** NUL-separated git output (`-z`) as its fields, without the empty one after the last NUL. */
export function splitNul(output: string): string[] {
  const fields = output.split('\0')
  if (fields.at(-1) === '') fields.pop()
  return fields
}

export interface StatusGroups {
  staged: ChangedFile[]
  changed: ChangedFile[]
  untracked: ChangedFile[]
}

const UNMERGED = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const STATUS_LETTERS: readonly ChangeStatus[] = ['A', 'M', 'D', 'R', 'C', 'T']

function statusLetter(code: string): ChangeStatus {
  return STATUS_LETTERS.find((letter) => letter === code) ?? 'M'
}

function changedFile(path: string, status: ChangeStatus, previousPath: string | null): ChangedFile {
  return { path, previousPath, status, additions: null, deletions: null }
}

/**
 * Parses `git status --porcelain=v1 -z`: `XY path`, where X is the index and Y the working tree,
 * and a rename or copy is followed by the path it came from. A file changed on both sides is
 * listed in both groups; a conflicted one is listed once, under Changed, as `U`.
 */
export function parseStatusPorcelain(output: string): StatusGroups {
  const groups: StatusGroups = { staged: [], changed: [], untracked: [] }
  const fields = splitNul(output)
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? ''
    if (field.length < 4 || field.charAt(2) !== ' ') continue
    const x = field.charAt(0)
    const y = field.charAt(1)
    const path = field.slice(3)
    const moved = x === 'R' || x === 'C' || y === 'R' || y === 'C'
    // The original path is the next field, and must be consumed even when the entry is skipped.
    const origin = moved ? (fields[index + 1] ?? null) : null
    if (moved) index += 1
    if (x === '!' && y === '!') continue
    if (x === '?' && y === '?') {
      groups.untracked.push(changedFile(path, '?', null))
      continue
    }
    if (UNMERGED.has(`${x}${y}`)) {
      groups.changed.push(changedFile(path, 'U', null))
      continue
    }
    if (x !== ' ') {
      groups.staged.push(changedFile(path, statusLetter(x), x === 'R' || x === 'C' ? origin : null))
    }
    if (y !== ' ') {
      groups.changed.push(
        changedFile(path, statusLetter(y), y === 'R' || y === 'C' ? origin : null),
      )
    }
  }
  return groups
}

export interface LineCounts {
  /** Null for a binary file, which has no lines to count. */
  additions: number | null
  deletions: number | null
}

function countField(value: string): number | null {
  return /^\d+$/.test(value) ? Number(value) : null
}

/**
 * Parses `git diff --numstat -z` into counts by path. A plain record is `added\tdeleted\tpath`;
 * a rename leaves the path empty and puts the old and new paths in the next two fields.
 */
export function parseNumstat(output: string): Map<string, LineCounts> {
  const counts = new Map<string, LineCounts>()
  const fields = splitNul(output)
  for (let index = 0; index < fields.length; index += 1) {
    const parts = (fields[index] ?? '').split('\t')
    const [added, deleted] = parts
    if (parts.length < 3 || added === undefined || deleted === undefined) continue
    let path = parts.slice(2).join('\t')
    if (path === '') {
      path = fields[index + 2] ?? ''
      index += 2
    }
    if (path === '') continue
    counts.set(path, { additions: countField(added), deletions: countField(deleted) })
  }
  return counts
}

/** The same files with the counts numstat reported for them; a file it did not list is left as is. */
export function withLineCounts(
  files: readonly ChangedFile[],
  counts: ReadonlyMap<string, LineCounts>,
): ChangedFile[] {
  return files.map((file) => {
    const count = counts.get(file.path)
    return count === undefined
      ? file
      : { ...file, additions: count.additions, deletions: count.deletions }
  })
}

/** How many lines a text holds: what a new file adds. A last line without a newline counts. */
export function countLines(text: string): number {
  if (text.length === 0) return 0
  let lines = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1
  }
  return text.endsWith('\n') ? lines : lines + 1
}

const BINARY_SNIFF_BYTES = 8000

/** Git's own test: a NUL in the first 8000 bytes means the file is not text. */
export function looksBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, BINARY_SNIFF_BYTES)
  for (let index = 0; index < end; index += 1) {
    if (bytes[index] === 0) return true
  }
  return false
}

/** A path as git writes it in a diff header: quoted when it holds a character a header cannot. */
function quotedDiffPath(side: 'a' | 'b', path: string): string {
  if (!/["\\\t\n]/.test(path)) return `${side}/${path}`
  const escaped = path
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\t', '\\t')
    .replaceAll('\n', '\\n')
  return `"${side}/${escaped}"`
}

/**
 * The diff of a file git does not track yet, written the way `git diff` would write a new file.
 * `git diff` leaves untracked files out, and showing one must not add it to the index, so main
 * builds the diff from the file itself. `text` is null for a binary or oversized file.
 */
export function untrackedFileDiff(path: string, text: string | null): string {
  const aSide = quotedDiffPath('a', path)
  const bSide = quotedDiffPath('b', path)
  const header = `diff --git ${aSide} ${bSide}\nnew file mode 100644\n`
  if (text === null) return `${header}Binary files /dev/null and ${bSide} differ\n`
  if (text.length === 0) return header
  const endsWithNewline = text.endsWith('\n')
  const lines = (endsWithNewline ? text.slice(0, -1) : text).split('\n')
  const body = lines.map((line) => `+${line.endsWith('\r') ? line.slice(0, -1) : line}`).join('\n')
  const tail = endsWithNewline ? '\n' : '\n\\ No newline at end of file\n'
  return `${header}--- /dev/null\n+++ ${bSide}\n@@ -0,0 +1,${String(lines.length)} @@\n${body}${tail}`
}

/** Output that was cut mid-line, cut back to its last whole line so a parser sees no half one. */
export function cutAtLineEnd(text: string): string {
  const end = text.lastIndexOf('\n')
  return end === -1 ? '' : text.slice(0, end + 1)
}

/**
 * Joins diffs until `maxLength` characters, never splitting one: a part that does not fit is
 * left out whole and `truncated` says so.
 */
export function joinDiffs(
  parts: readonly string[],
  maxLength: number,
): { diff: string; truncated: boolean } {
  let diff = ''
  let truncated = false
  for (const part of parts) {
    if (part.length === 0) continue
    if (diff.length + part.length > maxLength) {
      truncated = true
      continue
    }
    diff += part.endsWith('\n') ? part : `${part}\n`
  }
  return { diff, truncated }
}

function compareNames(a: string, b: string): number {
  const lowerA = a.toLowerCase()
  const lowerB = b.toLowerCase()
  if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * One level of a file listing: the folders and files directly inside `directory` (the empty
 * string for the top), folders first, each by name. `paths` are the files git listed, so a
 * folder exists here only because a listed file is somewhere under it.
 */
export function directoryChildren(
  paths: readonly string[],
  directory: string,
  limit: number,
): { entries: DirectoryEntry[]; truncated: boolean } {
  const prefix = directory === '' ? '' : `${directory}/`
  const folders = new Set<string>()
  const files = new Set<string>()
  for (const path of paths) {
    if (!path.startsWith(prefix)) continue
    const rest = path.slice(prefix.length)
    if (rest.length === 0) continue
    const slash = rest.indexOf('/')
    if (slash === -1) files.add(rest)
    else if (slash > 0) folders.add(rest.slice(0, slash))
  }
  const entries: DirectoryEntry[] = [
    ...[...folders].sort(compareNames).map((name): DirectoryEntry => {
      return { name, path: `${prefix}${name}`, kind: 'directory' }
    }),
    ...[...files].sort(compareNames).map((name): DirectoryEntry => {
      return { name, path: `${prefix}${name}`, kind: 'file' }
    }),
  ]
  return entries.length > limit
    ? { entries: entries.slice(0, limit), truncated: true }
    : { entries, truncated: false }
}

/**
 * A listing with the directories git cannot list added: git names files only, so a directory
 * that holds nothing yet (one just made in the explorer) would never show. `names` are the
 * directory's own subdirectories found on disk, already checked not to be ignored.
 */
export function withUnlistedDirectories(
  entries: readonly DirectoryEntry[],
  names: readonly string[],
  directory: string,
): DirectoryEntry[] {
  const prefix = directory === '' ? '' : `${directory}/`
  const known = new Set(entries.filter((entry) => entry.kind === 'directory').map((e) => e.name))
  const added = names.filter((name) => !known.has(name) && name !== '.git')
  if (added.length === 0) return [...entries]
  const folders = [...known, ...added].sort(compareNames)
  return [
    ...folders.map((name): DirectoryEntry => ({
      name,
      path: `${prefix}${name}`,
      kind: 'directory',
    })),
    ...entries.filter((entry) => entry.kind === 'file'),
  ]
}

function baseName(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? path : path.slice(slash + 1)
}

/**
 * The listed paths that hold every word of `query`, without case. A match in the file's own
 * name comes before a match in a folder's, and a shorter path before a longer one, so typing a
 * file name finds that file first.
 */
export function searchPaths(
  paths: readonly string[],
  query: string,
  limit: number,
): { paths: string[]; truncated: boolean } {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0)
  if (words.length === 0) return { paths: [], truncated: false }
  const matches: Array<{ path: string; inName: boolean }> = []
  const seen = new Set<string>()
  for (const path of paths) {
    if (seen.has(path)) continue
    const lower = path.toLowerCase()
    if (!words.every((word) => lower.includes(word))) continue
    seen.add(path)
    const name = baseName(lower)
    matches.push({ path, inName: words.every((word) => name.includes(word)) })
  }
  matches.sort((a, b) => {
    if (a.inName !== b.inName) return a.inName ? -1 : 1
    if (a.path.length !== b.path.length) return a.path.length - b.path.length
    return compareNames(a.path, b.path)
  })
  return {
    paths: matches.slice(0, limit).map((match) => match.path),
    truncated: matches.length > limit,
  }
}

const REF_NAME = /^[A-Za-z0-9._/-]{1,200}$/

/** A ref name git printed that is safe to hand back to git as an argument and to show. */
export function isPlainRefName(name: string): boolean {
  return REF_NAME.test(name) && !name.startsWith('-') && !name.includes('..')
}

const COMMIT_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

/** A full commit id as `git worktree list` prints one. */
export function isFullCommitSha(value: string): boolean {
  return COMMIT_SHA.test(value)
}

/**
 * The default branch from `git symbolic-ref --short refs/remotes/origin/HEAD`, e.g. `main` for
 * `origin/main`; null when the output is not that shape.
 */
export function defaultBranchFromOriginHead(output: string): string | null {
  const ref = output.trim()
  if (!ref.startsWith('origin/')) return null
  const name = ref.slice('origin/'.length)
  return name.length > 0 && isPlainRefName(name) ? name : null
}

/** Whether a worktree's commit is already part of the default branch, as far as git could say. */
export type Containment = 'contained' | 'not-contained' | 'unknown'

export interface SweepFacts {
  worktree: Worktree
  /** Whether the worktree's folder is still on disk. */
  folderExists: boolean
  /** The repository's default branch, or null when none could be found. */
  defaultBranch: string | null
  containment: Containment
}

export interface SweepVerdict {
  removable: boolean
  /** One sentence, safe to show: the evidence for removing it, or why it is kept. */
  reason: string
}

function changeCount(count: number): string {
  return count === 1 ? '1 uncommitted change' : `${String(count)} uncommitted changes`
}

/**
 * Whether a sweep may offer to remove a worktree, and the evidence. Two cases qualify: the
 * folder is gone and only git's record is left, or the worktree is clean and its commit is
 * already in the default branch, so removing the folder loses nothing. Everything else is kept,
 * and anything git could not answer counts against removal.
 */
export function sweepVerdict(facts: SweepFacts): SweepVerdict {
  const { worktree, defaultBranch } = facts
  const keep = (reason: string): SweepVerdict => ({ removable: false, reason })
  if (worktree.isMain) return keep('The main checkout is never removed.')
  if (!worktree.managed) return keep('Adamant did not create this worktree.')
  if (worktree.locked) return keep('Locked. Unlock it with git first.')
  if (worktree.prunable) {
    return facts.folderExists
      ? keep('Git reports it as broken. Repair or prune it with git first.')
      : { removable: true, reason: 'Its folder is gone; only git’s record of it is left.' }
  }
  if (!facts.folderExists) return keep('Its folder is missing, and git has not noticed yet.')
  if (worktree.dirtyCount === null) return keep('Git could not check it for changes.')
  if (worktree.dirtyCount > 0) return keep(`Has ${changeCount(worktree.dirtyCount)}.`)
  if (defaultBranch === null) return keep('The repository’s default branch could not be found.')
  if (facts.containment === 'unknown') {
    return keep(`Git could not compare it with ${defaultBranch}.`)
  }
  if (facts.containment === 'not-contained') {
    return keep(`Has commits that are not in ${defaultBranch}.`)
  }
  const subject = worktree.branch === null ? 'its commit' : worktree.branch
  return { removable: true, reason: `No changes, and ${subject} is already in ${defaultBranch}.` }
}
