// Which of a folder's reads a batch of disk changes makes stale. Pure and free of runtime
// imports, so node:test loads it as it is.
import type { WorkspaceFilesChange } from '@adamant/desktop-contract'

export interface StaleReads {
  /** Read the whole folder again: too much changed to name. */
  readonly everything: boolean
  /** Files whose content may differ: each open editor checks its file again. */
  readonly files: ReadonlyArray<string>
  /** Directory listings that may have gained or lost an entry ('' is the top). */
  readonly directories: ReadonlyArray<string>
  /** `git status` and the diffs. */
  readonly status: boolean
  /** The branch and the folder's own facts. */
  readonly folder: boolean
}

/**
 * A changed path may be a file or a directory, created or removed, so the listing it sits in is
 * stale, and so is its own listing in case it is a directory. Every ancestor is included too: a
 * file written under a directory that did not exist adds that directory to its parent's listing,
 * and the watcher may name only the file.
 */
export function staleReads(change: WorkspaceFilesChange): StaleReads {
  if (change.overflow) {
    return { everything: true, files: [], directories: [], status: true, folder: true }
  }
  const directories = new Set<string>()
  for (const path of change.paths) {
    directories.add(path)
    const parts = path.split('/')
    for (let depth = 0; depth < parts.length; depth += 1) {
      directories.add(parts.slice(0, depth).join('/'))
    }
  }
  return {
    everything: false,
    files: change.paths,
    directories: [...directories].sort(),
    status: change.paths.length > 0 || change.git,
    folder: change.git,
  }
}

/** Every path at or under `path`, out of a list: what a rename or delete of `path` touches. */
export function pathsUnder(paths: ReadonlyArray<string>, path: string): string[] {
  return paths.filter((candidate) => candidate === path || candidate.startsWith(`${path}/`))
}

/** `path` with the `from` it starts with replaced by `to`: where a moved entry's child went. */
export function movedPath(path: string, from: string, to: string): string {
  return path === from ? to : `${to}${path.slice(from.length)}`
}
