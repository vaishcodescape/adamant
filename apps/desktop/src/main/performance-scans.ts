// Performance scans of a registered folder, run by the local repository host as a read-only
// workflow (two scanners, then a ranker). The renderer names a folder; main checks it is one the
// user added, then performance-scan-reader.mts finds or registers it with the host and hands back
// the latest scan with its findings already validated and ranked.
import { realpath } from 'node:fs/promises'
import { type PerformanceScan } from '@adamant/desktop-contract'
import { type LocalHostClient } from './local-host-client'
import {
  cancelScan,
  createScanCache,
  readScan,
  sameScanPath,
  startScan,
  type ScanFolder,
} from './performance-scan-reader.mjs'
import { readGitOutput, registeredWorkspacePaths } from './workspaces'

type Host = Pick<LocalHostClient, 'request'>

/** One host serves the app for its whole life, so one cache does too. */
const cache = createScanCache()

async function registeredFolder(value: unknown): Promise<ScanFolder> {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    throw new Error('Choose a folder to scan')
  }
  if (!registeredWorkspacePaths().some((entry) => sameScanPath(entry, value))) {
    throw new Error('That folder is not in your list.')
  }
  const [headSha, root] = await Promise.all([headOf(value), realpath(value).catch(() => value)])
  return { folder: value, root, headSha }
}

async function headOf(folder: string): Promise<string | null> {
  const out = await readGitOutput(folder, ['rev-parse', 'HEAD'], 200)
  if (!out.ok || out.exitCode !== 0) return null
  const sha = out.stdout.trim()
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

export async function getPerformanceScan(
  host: Host,
  folderPath: unknown,
): Promise<PerformanceScan> {
  return readScan(host, cache, await registeredFolder(folderPath))
}

export async function startPerformanceScan(
  host: Host,
  folderPath: unknown,
): Promise<PerformanceScan> {
  return startScan(host, cache, await registeredFolder(folderPath))
}

export async function cancelPerformanceScan(
  host: Host,
  folderPath: unknown,
): Promise<PerformanceScan> {
  return cancelScan(host, cache, await registeredFolder(folderPath))
}
