import type { DetectedShell } from '@adamant/desktop-contract'

/**
 * Which shell programs a terminal may start. The renderer only ever names one by the `id` given
 * here, and main looks that id up in a fresh detection before it runs anything, so a path never
 * crosses from the renderer. Pure: the machine is handed in as a probe.
 */
export interface ShellProbe {
  platform: string
  env: Record<string, string | undefined>
  /** The account's shell from the user database, or null when it could not be read. */
  accountShell: string | null
  /** The text of /etc/shells, or null when there is none. */
  etcShells: string | null
  /** Whether the path is a file this user may run. */
  isExecutable: (path: string) => boolean
  /** The path with symbolic links resolved, or the path itself when that fails. */
  realPath: (path: string) => string
}

// Looked for by name in the usual directories. /etc/shells adds whatever else the system offers.
const POSIX_SHELL_NAMES = ['zsh', 'bash', 'fish', 'nu', 'pwsh', 'sh']
const POSIX_SHELL_DIRS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']
// A shell in one of these keeps its bare name as its id, so `zsh` means the system's zsh on
// every machine and does not change meaning when another zsh is installed beside it.
const SYSTEM_DIRS = ['/bin', '/usr/bin']
// Started as login shells, so a terminal in an app launched from the Dock still reads the
// profile that sets PATH. tcsh and csh take `-l` only as their sole flag, which it is.
const LOGIN_FLAG_SHELLS = ['zsh', 'bash', 'fish', 'sh', 'ksh', 'dash', 'tcsh', 'csh']

const MAX_SHELLS = 32

/**
 * Whether this path is a file the user can start. Windows has no Unix execute bit, and `X_OK`
 * there rejects shells that are installed and runnable.
 */
export function fileCanRun(
  file: string,
  platform: string,
  stat: (file: string) => { isFile(): boolean },
  access: (file: string) => void,
): boolean {
  try {
    if (!stat(file).isFile()) return false
    if (platform === 'win32') return true
    access(file)
    return true
  } catch {
    return false
  }
}

/** The program's name without its folder, and on Windows without `.exe` or its case. */
export function shellName(path: string, platform: string): string {
  const base = path.split(platform === 'win32' ? /[\\/]/ : '/').pop() ?? ''
  return platform === 'win32' ? base.toLowerCase().replace(/\.exe$/, '') : base
}

function posixDir(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}

function isPosixAbsolute(path: string): boolean {
  return path.startsWith('/') && !path.includes('\0')
}

/** The paths /etc/shells lists: one per line, comments and blanks left out. */
export function parseEtcShells(text: string | null): string[] {
  if (text === null) return []
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && isPosixAbsolute(line))
}

function posixLoginShell(probe: ShellProbe): string | null {
  const fallback = probe.platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
  const candidates = [probe.env.SHELL, probe.accountShell, fallback, '/bin/sh']
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue
    if (isPosixAbsolute(candidate) && probe.isExecutable(candidate)) return candidate
  }
  return null
}

function posixShellId(path: string, taken: ReadonlySet<string>): string {
  const name = shellName(path, 'posix')
  const dir = posixDir(path)
  const bare = SYSTEM_DIRS.includes(dir) && !taken.has(name)
  return bare ? name : `${name}:${dir}`
}

function detectPosixShells(probe: ShellProbe): DetectedShell[] {
  const login = posixLoginShell(probe)
  const usual = POSIX_SHELL_NAMES.flatMap((name) => POSIX_SHELL_DIRS.map((dir) => `${dir}/${name}`))
  const candidates = [
    ...(login === null ? [] : [login]),
    ...usual,
    ...parseEtcShells(probe.etcShells),
  ]

  // /bin is a link to /usr/bin on most Linux systems, so the same file turns up under both. Two
  // names for one file (sh and dash) stay apart: a shell behaves by the name it is started as.
  const seen = new Set<string>()
  const paths: string[] = []
  for (const path of candidates) {
    if (paths.length >= MAX_SHELLS) break
    const key = `${shellName(path, 'posix')}\0${probe.realPath(path)}`
    if (seen.has(key) || !probe.isExecutable(path)) continue
    seen.add(key)
    paths.push(path)
  }

  const names = paths.map((path) => shellName(path, 'posix'))
  const ids = new Set<string>()
  return paths.map((path, index) => {
    const name = names[index] ?? path
    const id = posixShellId(path, ids)
    ids.add(id)
    const shared = names.filter((other) => other === name).length > 1
    return {
      id,
      label: shared ? `${name} (${posixDir(path)})` : name,
      path,
      isDefault: path === login,
    }
  })
}

interface WindowsCandidate {
  id: string
  label: string
  paths: Array<string | null>
}

const under = (root: string | undefined, rest: string): string | null =>
  root === undefined || root.length === 0 ? null : `${root}\\${rest}`

function detectWindowsShells(probe: ShellProbe): DetectedShell[] {
  const { env } = probe
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
  const comSpec = env.ComSpec ?? env.COMSPEC
  const onPath = (env.Path ?? env.PATH ?? '')
    .split(';')
    .filter((dir) => dir.length > 0)
    .map((dir) => `${dir}\\pwsh.exe`)
  const candidates: WindowsCandidate[] = [
    {
      id: 'pwsh',
      label: 'PowerShell 7',
      paths: [
        under(env.ProgramFiles, 'PowerShell\\7\\pwsh.exe'),
        under(env.ProgramW6432, 'PowerShell\\7\\pwsh.exe'),
        ...onPath,
      ],
    },
    {
      id: 'powershell',
      label: 'Windows PowerShell',
      paths: [`${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`],
    },
    {
      id: 'cmd',
      label: 'Command Prompt',
      paths: [
        comSpec !== undefined && shellName(comSpec, 'win32') === 'cmd' ? comSpec : null,
        `${systemRoot}\\System32\\cmd.exe`,
      ],
    },
    {
      id: 'git-bash',
      label: 'Git Bash',
      paths: [
        under(env.ProgramFiles, 'Git\\bin\\bash.exe'),
        under(env['ProgramFiles(x86)'], 'Git\\bin\\bash.exe'),
        under(env.LOCALAPPDATA ?? env.LocalAppData, 'Programs\\Git\\bin\\bash.exe'),
      ],
    },
  ]

  const found: DetectedShell[] = []
  for (const candidate of candidates) {
    const path = candidate.paths.find((entry) => entry !== null && probe.isExecutable(entry))
    if (path === undefined || path === null) continue
    found.push({ id: candidate.id, label: candidate.label, path, isDefault: false })
  }
  // Windows has no login shell; its default command processor stands in for one.
  const fallback = found.find((shell) => shell.id === 'cmd') ?? found[0]
  return found.map((shell) => ({ ...shell, isDefault: shell === fallback }))
}

/** Every shell a terminal may start, the login shell first on macOS and Linux. */
export function detectShells(probe: ShellProbe): DetectedShell[] {
  return probe.platform === 'win32' ? detectWindowsShells(probe) : detectPosixShells(probe)
}

/**
 * The shell a request names: the one with that id, or the login shell for null. Null when the
 * id is not in the list, which is the only way a renderer string can fail to pick a program.
 */
export function resolveShell(
  shells: readonly DetectedShell[],
  shellId: string | null,
): DetectedShell | null {
  if (shellId === null) return shells.find((shell) => shell.isDefault) ?? null
  return shells.find((shell) => shell.id === shellId) ?? null
}

/** The arguments a shell starts with when Settings gives none. */
export function defaultShellArgs(shellPath: string, platform: string): string[] {
  const name = shellName(shellPath, platform)
  if (platform === 'win32') {
    // Git's bash only finds its own tools from a login shell.
    return name === 'bash' ? ['--login', '-i'] : []
  }
  return LOGIN_FLAG_SHELLS.includes(name) ? ['-l'] : []
}
