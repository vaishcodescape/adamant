import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants as osConstants, setPriority } from 'node:os'
// Shims exist only on Windows, so their paths follow Windows rules wherever this is tested.
import { win32 } from 'node:path'

/**
 * Starting, prioritising and stopping the coding-agent CLIs the same way on macOS, Windows and
 * Linux. Shared by the worker, the local host and Electron's main process, so a fix to how a
 * child is run reaches every place that runs one.
 */

/** What to spawn for a CLI on this platform. */
export interface LaunchPlan {
  readonly command: string
  readonly args: readonly string[]
  /** Set when the CLI's script runs under Electron's own binary, which must act as Node. */
  readonly env: Readonly<Record<string, string>>
}

const SHIM = /\.(?:cmd|bat)$/i
const CODEX_NPM_ENTRY = /\\@openai\\codex\\bin\\codex\.js$/i

/**
 * The script an npm or pnpm Windows shim (`codex.cmd`, `claude.cmd`) runs, or null when the file
 * is not one. The shims end in a line like `"%_prog%" "%dp0%\node_modules\…\cli.js" %*`; the last
 * quoted path under the shim's own folder on the line that passes `%*` along is the target.
 * pnpm quotes that script as an absolute path when the store is on another drive, with no `%dp0%`.
 */
export function shimTarget(shimPath: string, text: string): string | null {
  const folder = win32.dirname(shimPath)
  for (const line of text.split(/\r?\n/).reverse()) {
    if (!line.includes('%*')) continue
    const quoted = [...line.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '')
    const candidates = quoted.filter((token) => !/node\.exe$/i.test(token))
    const relative = candidates.filter((token) => /%~?dp0%?/i.test(token)).at(-1)
    if (relative !== undefined) {
      const rest = relative.replace(/%~?dp0%?[\\/]?/i, '').replace(/[\\/]/g, '\\')
      return win32.normalize(win32.join(folder, rest))
    }
    const absolute = candidates.filter((token) => win32.isAbsolute(token)).at(-1)
    if (absolute !== undefined) return win32.normalize(absolute)
  }
  return null
}

function codexWindowsExecutable(target: string): string | undefined {
  if (!CODEX_NPM_ENTRY.test(target)) return
  const arch = process.arch
  if (arch !== 'x64' && arch !== 'arm64') return
  let entry: string
  try {
    entry = realpathSync(target)
  } catch {
    return
  }
  const root = win32.dirname(win32.dirname(entry))
  let nativeRoot = root
  try {
    nativeRoot = win32.dirname(
      createRequire(entry).resolve(`@openai/codex-win32-${arch}/package.json`),
    )
  } catch {
    // The npm launcher also supports distributions with the executable bundled beside its script.
  }
  const triple = arch === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc'
  const executable = win32.join(nativeRoot, 'vendor', triple, 'bin', 'codex.exe')
  if (existsSync(executable)) return executable
}

/**
 * How to run `binary` with `args`. Everywhere but Windows that is the binary itself. On Windows an
 * npm shim cannot be spawned without a shell (Node refuses `.cmd` with EINVAL since 20.12), and
 * through `cmd.exe` an argument such as a prompt could be read as shell syntax. Run the executable
 * or script behind the shim directly, with the arguments passed exactly as given.
 */
export function launchPlan(
  binary: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
  exists: (path: string) => boolean = existsSync,
): LaunchPlan {
  if (platform !== 'win32' || !SHIM.test(binary)) return { command: binary, args, env: {} }
  let text: string
  try {
    text = read(binary)
  } catch {
    throw new Error(`${binary} could not be read to start it.`)
  }
  const target = shimTarget(binary, text)
  if (target === null) {
    throw new Error(`${binary} is not a script Adamant knows how to start; reinstall the CLI.`)
  }
  // A native binary behind the shim runs as itself.
  if (win32.extname(target).toLowerCase() === '.exe') return { command: target, args, env: {} }
  // The npm launcher spawns its own console. Starting the app-server directly lets Electron hide it.
  if (args[0] === 'app-server') {
    const executable = codexWindowsExecutable(target)
    if (executable) return { command: executable, args, env: {} }
  }
  // The shim prefers a node.exe beside it; so does this. Otherwise this process's own runtime:
  // Electron's binary acts as Node when told to, and plain Node ignores the variable.
  const beside = win32.join(win32.dirname(binary), 'node.exe')
  if (exists(beside)) return { command: beside, args: [target, ...args], env: {} }
  return {
    command: process.execPath,
    args: [target, ...args],
    env: process.versions.electron === undefined ? {} : { ELECTRON_RUN_AS_NODE: '1' },
  }
}

/**
 * Background work (agent CLIs, the tools they start, usage reads) runs below normal priority, so
 * the window, the editor and the person's own terminals stay responsive while it runs. Children
 * inherit it: `nice` on macOS and Linux, the priority class on Windows. Best-effort: a process
 * that already exited, or a platform that refuses, simply keeps its priority.
 */
export function runInBackground(child: Pick<ChildProcess, 'pid'>): void {
  if (child.pid === undefined) return
  try {
    setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // Already gone, or not ours to change.
  }
}

/** How long a caller waits for `taskkill` before carrying on without it. */
const TASKKILL_WAIT_MS = 5_000

/**
 * Ends a child and everything it started. On macOS and Linux the child leads its own process
 * group (spawn it `detached`), so the group gets the signal. Windows has no groups and no signals:
 * `taskkill /T /F` ends the tree, and an agent CLI's shells, test runners and dev servers with it.
 *
 * Settles once the kill has been delivered: at once where a signal is, and on Windows when
 * `taskkill` has exited, so a caller that awaits it knows the helpers are gone too. `/T` finds the
 * tree through the child, so it must run while the child is still alive.
 */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  const pid = child.pid
  if (pid === undefined) return Promise.resolve()
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, TASKKILL_WAIT_MS)
      timer.unref()
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
        killer.on('error', () => {
          child.kill()
          done()
        })
        killer.on('exit', done)
        killer.unref()
      } catch {
        child.kill()
        done()
      }
    })
  }
  try {
    process.kill(-pid, signal)
  } catch {
    // Not a group leader, or already gone; the direct signal below still applies.
  }
  try {
    child.kill(signal)
  } catch {
    // Already gone.
  }
  return Promise.resolve()
}

/** Whether a POSIX child should lead its own group, so `killTree` can reach its descendants. */
export const DETACH_FOR_TREE_KILL = process.platform !== 'win32'
