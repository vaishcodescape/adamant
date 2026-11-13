import { lstatSync } from 'node:fs'
import { lstat, mkdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { isPathInside } from './git-worktrees.mjs'
import { relativePathSegments } from './workspace-file-rules.mjs'
import { differsOnlyInCase, moveProblem } from './workspace-watch-rules.mjs'
import { ignoredPaths, realPath, resolveFolder } from './workspace-files'

/**
 * The explorer's changes to a folder: make a directory, rename or move a file or directory, and
 * put one in the Trash. New files are made by `writeWorkspaceFile` with no expected revision.
 *
 * The rules match the reads and saves: the folder must be a saved workspace or one of its
 * worktrees, a path must be a plain path inside it (never `.git`), whatever is touched must stay
 * inside it once links are resolved, and a path git ignores is refused, since the tree never
 * shows one and acting on it from here would act on something the person cannot see.
 * Nothing is deleted outright: delete means the system Trash, where it can be restored.
 */

const OUTSIDE = 'That path is not inside the folder.'
const IGNORED = 'Git ignores that path, so it is not shown here.'

function segmentsOf(path: string): string[] {
  const segments = relativePathSegments(path)
  if (segments === null) throw new Error(OUTSIDE)
  return segments
}

/**
 * The entry a path names, as itself: a link is the link, not what it points to. Its directory
 * must resolve to somewhere inside the folder.
 */
function existingEntry(root: string, segments: readonly string[]): string {
  const target = join(root, ...segments)
  if (lstatSync(target, { throwIfNoEntry: false }) === undefined) {
    throw new Error('That is no longer on disk.')
  }
  const parent = realPath(dirname(target))
  if (parent === null || (parent !== root && !isPathInside(root, parent))) throw new Error(OUTSIDE)
  return join(parent, segments[segments.length - 1] ?? '')
}

/** Where a new entry goes, once its nearest existing ancestor is checked to be in the folder. */
function newEntry(root: string, segments: readonly string[]): string {
  for (let depth = segments.length - 1; depth >= 0; depth -= 1) {
    const ancestor = join(root, ...segments.slice(0, depth))
    if (lstatSync(ancestor, { throwIfNoEntry: false }) === undefined) continue
    const real = realPath(ancestor)
    if (real === null || (real !== root && !isPathInside(root, real))) throw new Error(OUTSIDE)
    return join(real, ...segments.slice(depth))
  }
  throw new Error(OUTSIDE)
}

async function refuseIgnored(root: string, paths: readonly string[]): Promise<void> {
  const ignored = await ignoredPaths(root, paths)
  if (ignored === null) throw new Error('Git could not check that path.')
  if (paths.some((path) => ignored.has(path))) throw new Error(IGNORED)
}

export async function createWorkspaceDirectory(folder: string, path: string): Promise<void> {
  const { root } = await resolveFolder(folder)
  const segments = segmentsOf(path)
  const target = newEntry(root, segments)
  if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
    throw new Error('Something with that name is already there.')
  }
  await refuseIgnored(root, [path])
  await mkdir(target, { recursive: true })
}

export async function moveWorkspacePath(folder: string, from: string, to: string): Promise<void> {
  const { root } = await resolveFolder(folder)
  const fromSegments = segmentsOf(from)
  const toSegments = segmentsOf(to)
  const problem = moveProblem(from, to)
  if (problem !== null) throw new Error(problem)
  const source = existingEntry(root, fromSegments)
  await refuseIgnored(root, [from, to])

  const target = newEntry(root, toSegments)
  const existing = await lstat(target).catch(() => null)
  if (existing !== null) {
    // On a case-insensitive disk `Readme.md` → `README.md` finds the source itself there.
    const same = await lstat(source)
    const renamingCase =
      differsOnlyInCase(from, to) && existing.ino === same.ino && existing.dev === same.dev
    if (!renamingCase) throw new Error('Something with that name is already there.')
    const hop = join(dirname(source), `.${randomUUID()}.adamant-rename`)
    await rename(source, hop)
    await rename(hop, target)
    return
  }
  await mkdir(dirname(target), { recursive: true })
  await rename(source, target)
}

export async function trashWorkspacePath(folder: string, path: string): Promise<void> {
  const { root } = await resolveFolder(folder)
  const source = existingEntry(root, segmentsOf(path))
  await refuseIgnored(root, [path])
  await shell.trashItem(source)
}
