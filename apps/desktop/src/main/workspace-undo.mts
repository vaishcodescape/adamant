import type { WorkspaceStatus } from '@adamant/desktop-contract'

/** Include both sides of a rename so neither the old nor new path is left behind. */
export function undoPaths(status: WorkspaceStatus): string[] {
  return [
    ...new Set(
      [...status.staged, ...status.changed, ...status.untracked].flatMap((file) =>
        file.previousPath === null ? [file.path] : [file.path, file.previousPath],
      ),
    ),
  ]
}

/** A stash is the backup and the undo in one Git operation; never reset or clean first. */
export async function stashChanges(
  paths: readonly string[],
  status: WorkspaceStatus,
  label: string,
  run: (args: readonly string[], input?: string) => Promise<string>,
): Promise<void> {
  const current = new Set(undoPaths(status))
  if (
    status.truncated ||
    paths.length === 0 ||
    current.size !== paths.length ||
    paths.some((path) => !current.has(path))
  ) {
    throw new Error('The changed file list changed. Refresh it and try again.')
  }
  if ([...status.staged, ...status.changed].some((file) => file.status === 'U')) {
    throw new Error('Resolve the merge conflicts before undoing changes.')
  }
  // The complete list was checked above. A directory pathspec also covers a rename's deleted
  // source, which an explicit file pathspec can no longer match in the index during stash.
  await run([
    '--literal-pathspecs',
    '-c',
    'core.fsmonitor=false',
    'stash',
    'push',
    '--include-untracked',
    '--message',
    label,
    '--',
    '.',
  ])
}
