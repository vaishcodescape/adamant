import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  WORKSPACE_FILE_WRITE_MAX_BYTES,
  type WorkspaceFileWrite,
  type WorkspaceFileWriteResult,
} from '@adamant/desktop-contract'
import { isPathInside } from './git-worktrees.mjs'
import { relativePathSegments } from './workspace-file-rules.mjs'
import { fileRevision, temporarySiblingName, writeDecision } from './workspace-file-write-rules.mjs'
import { listedFile, realPath, resolveFolder } from './workspace-files'

/**
 * Saves into a workspace folder: the editor's Save and an agent patch the person applied. Each
 * write is a compare-and-swap on the file's revision (see workspace-file-write-rules.mts), made
 * through a temporary file renamed over the target, and writes to one file run one at a time.
 *
 * The same folder rules as reading hold: the folder must be a saved workspace or one of its
 * worktrees, an existing file must be one git lists there (so not an ignored `.env`, nothing
 * under `.git`), and the real location must stay inside the folder. A new file may only be
 * created under directories that are themselves inside it.
 */

const OUTSIDE = 'That path is not inside the folder.'

// One chain per real path: a second save to a file waits for the first to finish.
const writeChains = new Map<string, Promise<unknown>>()

function serialised<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = writeChains.get(key) ?? Promise.resolve()
  const next = previous.then(run, run)
  writeChains.set(key, next)
  void next.finally(() => {
    if (writeChains.get(key) === next) writeChains.delete(key)
  })
  return next
}

async function revisionAt(path: string): Promise<string | null> {
  try {
    return fileRevision(await readFile(path))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * Where a new file goes: the target path, once its nearest existing parent is checked to be
 * inside the folder with links resolved. Directories that do not exist yet are created by the
 * write, and a directory made there cannot be a link.
 */
function newFileTarget(root: string, segments: readonly string[]): string {
  for (let depth = segments.length - 1; depth >= 0; depth -= 1) {
    const ancestor = join(root, ...segments.slice(0, depth))
    if (lstatSync(ancestor, { throwIfNoEntry: false }) === undefined) continue
    const real = realPath(ancestor)
    if (real === null || (real !== root && !isPathInside(root, real))) throw new Error(OUTSIDE)
    return join(real, ...segments.slice(depth))
  }
  throw new Error(OUTSIDE)
}

/**
 * Writes `bytes` beside `target` and renames it over. Checks the disk once more after the
 * temporary file is written, which narrows the window a change elsewhere could fall into to the
 * rename itself.
 */
async function swapIn(
  target: string,
  bytes: Uint8Array,
  expected: string | null,
): Promise<WorkspaceFileWriteResult | null> {
  const existing = await stat(target).catch(() => null)
  if (existing !== null && !existing.isFile()) throw new Error('That is not a file.')
  const temp = join(dirname(target), temporarySiblingName(basename(target), randomUUID()))
  const handle = await open(temp, 'wx', existing === null ? 0o644 : existing.mode & 0o777)
  try {
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    const current = await revisionAt(target)
    if (current !== expected) {
      await rm(temp, { force: true })
      return { status: 'conflict', currentRevision: current }
    }
    await rename(temp, target)
    return null
  } catch (err) {
    await rm(temp, { force: true })
    throw err
  }
}

export async function writeWorkspaceFile(
  request: WorkspaceFileWrite,
): Promise<WorkspaceFileWriteResult> {
  const { root } = await resolveFolder(request.folder)
  const segments = relativePathSegments(request.path)
  if (segments === null) throw new Error(OUTSIDE)
  const bytes = Buffer.from(request.text, 'utf8')
  if (bytes.length > WORKSPACE_FILE_WRITE_MAX_BYTES) {
    throw new Error('That file is too large to save from here.')
  }

  let target: string
  if (request.expectedRevision === null) {
    target = newFileTarget(root, segments)
  } else {
    const listed = await listedFile(root, request.path)
    // Listed but gone from disk: the save conflicts with that deletion rather than undoing it.
    if (listed === null) return { status: 'conflict', currentRevision: null }
    target = listed
  }

  return serialised(target, async () => {
    const next = fileRevision(bytes)
    const current = await revisionAt(target)
    const decision = writeDecision({ current, expected: request.expectedRevision, next })
    if (decision === 'conflict') return { status: 'conflict', currentRevision: current }
    if (decision === 'write') {
      if (request.expectedRevision === null) await mkdir(dirname(target), { recursive: true })
      const refused = await swapIn(target, bytes, current)
      if (refused !== null) return refused
    }
    return { status: 'saved', revision: next, size: bytes.length }
  })
}
