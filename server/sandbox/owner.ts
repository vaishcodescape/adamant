import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export interface FileOwner {
  readonly uid: number
  readonly gid: number
}

/**
 * Who a sandbox container runs as: uid 1000, which is the Node images' `node` user and the
 * numeric user the Python profile asks for. A container is never root.
 */
export const SANDBOX_OWNER: FileOwner = { uid: 1000, gid: 1000 }

/**
 * Who must own what a sandbox container writes to, or null when the worker's own files already
 * do. A worker running as root (the Compose deployment, for the Docker socket) creates a
 * checkout no container could write to: the install then fails on its first `mkdir`, whatever
 * the candidate is. A worker that is not root cannot give files away, and is left as it is.
 */
export function sandboxOwner(uid: number | undefined = process.getuid?.()): FileOwner | null {
  return uid === 0 ? SANDBOX_OWNER : null
}

/**
 * Gives `target` and everything under it to `owner`. Links are given away themselves and never
 * followed. The top directory changes hands last, so a tree left half done by a crash still
 * reads as not handed over. Only for trees no container can write to.
 */
export async function chownTree(target: string, owner: FileOwner): Promise<void> {
  const entry = await fs.lstat(target)
  if (entry.isDirectory()) {
    for (const name of await fs.readdir(target)) await chownTree(path.join(target, name), owner)
  }
  await fs.lchown(target, owner.uid, owner.gid)
}
