import { execFile } from 'node:child_process'
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs'
import { readlink } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { type DetectedShell } from '@adamant/desktop-contract'
import { detectShells } from './shells.mjs'
import { parseLsofCwd } from './tracking.mjs'

/** The reads from this machine that the terminal rules are handed. Nothing here runs a shell. */

const CWD_PROBE_TIMEOUT_MS = 2_000

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function accountShell(): string | null {
  try {
    return userInfo().shell
  } catch {
    // An account with no entry in the user database.
    return null
  }
}

function etcShells(): string | null {
  if (process.platform === 'win32') return null
  try {
    return readFileSync('/etc/shells', 'utf8')
  } catch {
    return null
  }
}

/**
 * The shells on this computer, read afresh each time: a shell installed or removed while the
 * app is open is found, or refused, without a restart.
 */
export function detectInstalledShells(): DetectedShell[] {
  return detectShells({
    platform: process.platform,
    env: process.env,
    accountShell: accountShell(),
    etcShells: etcShells(),
    isExecutable: isExecutableFile,
    realPath,
  })
}

export function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

/**
 * Where a running process is now, or null when this system has no cheap way to say. Linux
 * keeps it as a link under /proc; macOS has no such file, so its own `lsof` is asked, by
 * absolute path and with an argument array.
 */
export function readProcessCwd(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    return readlink(`/proc/${pid}/cwd`).catch(() => null)
  }
  if (process.platform !== 'darwin') return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(
      '/usr/sbin/lsof',
      ['-a', '-d', 'cwd', '-Fn', '-p', String(pid)],
      { timeout: CWD_PROBE_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout) => resolve(error === null ? parseLsofCwd(stdout) : null),
    )
  })
}
