import path from 'node:path'

/**
 * Path of `resolved` relative to `root`, or null when it is not strictly inside.
 * `realpath` on Windows can spell the same directory differently from `path.join`
 * (slash direction, drive-letter case, a trailing separator). A prefix check misses those.
 */
export function relativeInsideRoot(
  root: string,
  resolved: string,
  platform: NodeJS.Platform | 'posix' = process.platform,
): string | null {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const relative = paths.relative(root, resolved)
  if (
    relative.length === 0 ||
    relative === '..' ||
    relative.startsWith(`..${paths.sep}`) ||
    paths.isAbsolute(relative)
  ) {
    return null
  }
  return relative
}
