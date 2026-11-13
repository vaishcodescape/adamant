/**
 * The rules behind the folder watcher, kept free of Electron and the filesystem so each one can
 * be tested on its own. `workspace-watcher.ts` owns the watches and sends what these allow.
 *
 * The watcher reports which paths moved, never what is in them: the renderer reads a changed
 * path again through the same checked reads as always, so a watch event can never carry content
 * past the folder rules.
 */

export type WatchedChange =
  | { readonly kind: 'ignore' }
  /** The repository's own state: its index, HEAD or refs. Git status is stale. */
  | { readonly kind: 'git' }
  | { readonly kind: 'path'; readonly path: string }
  /** The platform did not say which path; anything may have changed. */
  | { readonly kind: 'unknown' }

// Files under `.git` whose change means `git status` or the branch may read differently.
const GIT_STATE = /^(?:index|HEAD|ORIG_HEAD|MERGE_HEAD|packed-refs|refs\/.+)$/
// A save writes `.<name>.adamant-<nonce>.tmp` beside the file and renames it over (see
// workspace-file-write-rules.mts); the rename itself is reported under the file's own name.
const SAVE_TEMPORARY = /^\..+\.adamant-[0-9a-f-]+\.tmp$/
// Never shown in the tree and often churned by tools: a dependency install would otherwise send
// thousands of paths nobody is looking at.
const NOISY_SEGMENTS = new Set(['node_modules', '.DS_Store'])

/** One event from a recursive `fs.watch`, as a change the renderer should hear about. */
export function classifyChange(filename: string | null, windows: boolean): WatchedChange {
  if (filename === null || filename.length === 0) return { kind: 'unknown' }
  const path = (windows ? filename.replaceAll('\\', '/') : filename).replace(/^\.\//, '')
  const segments = path.split('/').filter((segment) => segment.length > 0)
  if (segments.length === 0) return { kind: 'unknown' }
  if (segments[0] === '.git') {
    return GIT_STATE.test(segments.slice(1).join('/')) ? { kind: 'git' } : { kind: 'ignore' }
  }
  if (segments.some((segment) => NOISY_SEGMENTS.has(segment))) return { kind: 'ignore' }
  if (SAVE_TEMPORARY.test(segments[segments.length - 1] ?? '')) return { kind: 'ignore' }
  return { kind: 'path', path: segments.join('/') }
}

export interface ChangeSummary {
  readonly paths: string[]
  readonly git: boolean
  readonly overflow: boolean
}

/**
 * The changes gathered between two sends. Past `limit` distinct paths it stops listing them and
 * says the folder should be read again whole, which is cheaper than naming each one.
 */
export class ChangeBatch {
  private readonly paths = new Set<string>()
  private git = false
  private overflow = false

  private readonly limit: number

  constructor(limit: number) {
    this.limit = limit
  }

  add(change: WatchedChange): boolean {
    switch (change.kind) {
      case 'ignore':
        return false
      case 'git':
        this.git = true
        return true
      case 'unknown':
        this.overflow = true
        return true
      case 'path':
        if (!this.overflow) {
          this.paths.add(change.path)
          if (this.paths.size > this.limit) {
            this.overflow = true
            this.paths.clear()
          }
        }
        return true
    }
  }

  get empty(): boolean {
    return this.paths.size === 0 && !this.git && !this.overflow
  }

  /** What was gathered, in order, and a fresh start. */
  take(): ChangeSummary {
    const summary = { paths: [...this.paths].sort(), git: this.git, overflow: this.overflow }
    this.paths.clear()
    this.git = false
    this.overflow = false
    return summary
  }
}

/**
 * Why a rename or move cannot happen, before anything on disk is looked at, or null. Paths are
 * relative and already checked to be paths inside the folder.
 */
export function moveProblem(from: string, to: string): string | null {
  if (from === to) return 'That is already its name.'
  if (to.startsWith(`${from}/`)) return 'A folder cannot be moved into itself.'
  return null
}

/** Two paths that name the same entry on a case-insensitive disk: `Readme.md` and `README.md`. */
export function differsOnlyInCase(from: string, to: string): boolean {
  return from !== to && from.toLowerCase() === to.toLowerCase()
}
