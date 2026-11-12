import fs from 'node:fs/promises'
import path from 'node:path'

/** A heal is bounded far below this, so anything this old was left by a worker that died. */
export const LEFTOVER_MAX_AGE_MS = 24 * 60 * 60_000

/**
 * Removes directories under `root` that nothing has touched for `maxAgeMs`: run checkouts and CLI
 * scratch folders a crashed worker never got to clean up. `prefix` limits it to our own names in a
 * shared folder such as the system temp directory, and `skip` keeps the package caches.
 * Returns the names removed.
 */
export async function removeStaleDirs(
  root: string,
  options: { maxAgeMs: number; prefix?: string; skip?: readonly string[] },
  now = Date.now(),
): Promise<string[]> {
  const names = await fs.readdir(root).catch(() => [] as string[])
  const removed: string[] = []
  for (const name of names) {
    if (options.skip?.includes(name)) continue
    if (options.prefix !== undefined && !name.startsWith(options.prefix)) continue
    const dir = path.join(root, name)
    const entry = await fs.lstat(dir).catch(() => null)
    if (!entry?.isDirectory()) continue
    if (now - entry.mtimeMs < options.maxAgeMs) continue
    await fs.rm(dir, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}
