// `import type` only: the tests run this file without a bundler (see validate.mts).
import type { GitBranch, GitHunk } from '@adamant/desktop-contract'

/**
 * The rules behind the Changes panel's git writes, kept free of Electron and child processes so
 * each one can be tested on its own. `workspace-git.ts` runs git with what these allow.
 */

const MAX_COMMIT_MESSAGE = 64 * 1024
const MAX_HUNK_LINES = 20_000
// A path git would write quoted in a diff header. The patch is built here rather than taken from
// the renderer, and such a name would need git's C quoting to round-trip; refusing it is simpler
// than getting that wrong, and the file can still be staged whole.
function needsQuoting(path: string): boolean {
  for (const character of path) {
    const code = character.charCodeAt(0)
    if (code < 0x20 || code === 0x7f || character === '"' || character === '\\') return true
  }
  return false
}

/**
 * A patch holding one hunk of one file, for `git apply --cached`. Built from the hunk's lines
 * and the path named by the request, so the renderer chooses which lines move into or out of the
 * index but never which file the patch touches. The header counts are taken from the lines, not
 * trusted. Null for a hunk that is not one: no change in it, a line holding a newline, or too big.
 */
export function hunkPatch(path: string, hunk: GitHunk): string | null {
  if (needsQuoting(path)) return null
  if (!Number.isInteger(hunk.oldStart) || !Number.isInteger(hunk.newStart)) return null
  if (hunk.oldStart < 0 || hunk.newStart < 0 || hunk.lines.length > MAX_HUNK_LINES) return null
  let oldLines = 0
  let newLines = 0
  let changes = 0
  const body: string[] = []
  for (const line of hunk.lines) {
    if (line.text.includes('\n')) return null
    switch (line.kind) {
      case 'context':
        oldLines += 1
        newLines += 1
        body.push(` ${line.text}`)
        break
      case 'del':
        oldLines += 1
        changes += 1
        body.push(`-${line.text}`)
        break
      case 'add':
        newLines += 1
        changes += 1
        body.push(`+${line.text}`)
        break
      case 'meta':
        // Only git's own marker; anything else in a hunk is not part of a patch.
        if (!line.text.startsWith('\\ ')) return null
        body.push(line.text)
        break
    }
  }
  if (changes === 0) return null
  const header = `@@ -${String(hunk.oldStart)},${String(oldLines)} +${String(hunk.newStart)},${String(newLines)} @@`
  return [`--- a/${path}`, `+++ b/${path}`, header, ...body, ''].join('\n')
}

/** Why a commit message cannot be used, or null. */
export function commitMessageProblem(message: string): string | null {
  if (message.trim().length === 0) return 'Write a commit message first.'
  if (message.length > MAX_COMMIT_MESSAGE) return 'That commit message is too long.'
  if (message.includes('\0')) return 'A commit message cannot hold a NUL character.'
  return null
}

/** The first line of a message, as git shows it in a log. */
export function commitSummary(message: string): string {
  return message.trim().split('\n', 1)[0]?.trim() ?? ''
}

const FIELD = '\x1f'

/** The format `parseBranches` reads, for `git for-each-ref refs/heads`. */
export const BRANCH_FORMAT = [
  '%(HEAD)',
  '%(refname:short)',
  '%(upstream:short)',
  '%(upstream:track,nobracket)',
].join(FIELD)

/** Local branches, the checked-out one first, then by name. */
export function parseBranches(output: string): GitBranch[] {
  const branches: GitBranch[] = []
  for (const line of output.split('\n')) {
    if (line.trim() === '') continue
    const [head, name, upstream, track] = line.split(FIELD)
    if (name === undefined || name === '') continue
    const ahead = /ahead (\d+)/.exec(track ?? '')?.[1]
    const behind = /behind (\d+)/.exec(track ?? '')?.[1]
    branches.push({
      name,
      current: head === '*',
      upstream: upstream === undefined || upstream === '' ? null : upstream,
      ahead: ahead === undefined ? 0 : Number(ahead),
      behind: behind === undefined ? 0 : Number(behind),
    })
  }
  return branches.sort(
    (left, right) =>
      Number(right.current) - Number(left.current) || left.name.localeCompare(right.name),
  )
}

export type GitWrite = 'stage' | 'unstage' | 'hunk' | 'commit' | 'switch'

/**
 * One sentence, safe to show, for a git write that failed. Like the reads, stderr is matched,
 * never passed through: it can hold paths, remote URLs and whatever a hook printed. Where only
 * the output would explain it (a hook), the sentence says where to see it.
 */
export function describeWriteFailure(task: GitWrite, stderr: string): string {
  const text = stderr.toLowerCase()
  if (text.includes('index.lock')) {
    return 'Another git command is using this repository. Try again when it finishes.'
  }
  if (text.includes('dubious ownership')) {
    return 'Git does not trust the owner of that folder. Add it to safe.directory first.'
  }
  switch (task) {
    case 'commit':
      if (text.includes('please tell me who you are') || text.includes('empty ident')) {
        return 'Git needs your name and email first: set user.name and user.email.'
      }
      if (text.includes('nothing to commit') || text.includes('no changes added')) {
        return 'Nothing is staged, so there is nothing to commit.'
      }
      if (text.includes('gpg') || text.includes('signing')) {
        return 'Git could not sign the commit. Check your signing setup in a terminal.'
      }
      if (text.includes('hook')) {
        return 'A commit hook stopped the commit. Run git commit in a terminal to see what it said.'
      }
      return 'Git could not make the commit. Run git commit in a terminal to see why.'
    case 'switch':
      if (text.includes('would be overwritten')) {
        return 'Switching would overwrite uncommitted changes. Commit or stash them first.'
      }
      if (text.includes('already exists')) return 'A branch with that name already exists.'
      if (text.includes('invalid reference') || text.includes('not a valid branch name')) {
        return 'There is no branch with that name.'
      }
      if (text.includes('you need to resolve') || text.includes('unmerged')) {
        return 'Resolve the merge conflicts before switching branch.'
      }
      return 'Git could not switch branch.'
    case 'hunk':
      if (text.includes('patch does not apply') || text.includes('patch failed')) {
        return 'That change no longer matches the file. Refresh the diff and try again.'
      }
      return 'Git could not move that change.'
    case 'stage':
      return 'Git could not stage that.'
    case 'unstage':
      return 'Git could not unstage that.'
  }
}
