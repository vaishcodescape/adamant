/**
 * Read by the agent (the PR's list of changed files) and by the API (the run
 * inspector's Changes tab), so both count a diff the same way.
 */
export interface FileChange {
  readonly path: string
  readonly added: number
  readonly removed: number
}

/** Files a unified diff touches, with its added and removed line counts. */
export function summarizePatch(patch: string): FileChange[] {
  const files: { path: string; added: number; removed: number }[] = []
  let current: { path: string; added: number; removed: number } | null = null
  let inHunk = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      // `diff --git a/x b/y`: y is the name after the change, which a rename moves to.
      const path = line.match(/ b\/(.+)$/)?.[1] ?? line.slice('diff --git '.length)
      current = { path, added: 0, removed: 0 }
      files.push(current)
      inHunk = false
    } else if (line.startsWith('+++ ') && !inHunk) {
      const path = line.slice(4).replace(/^b\//, '')
      if (!current) {
        current = { path, added: 0, removed: 0 }
        files.push(current)
      } else if (path !== '/dev/null') {
        current.path = path
      }
    } else if (line.startsWith('@@')) {
      inHunk = true
    } else if (current && inHunk && line.startsWith('+')) {
      current.added += 1
    } else if (current && inHunk && line.startsWith('-')) {
      current.removed += 1
    }
  }
  return files
}
