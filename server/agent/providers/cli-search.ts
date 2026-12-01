import { win32 } from 'node:path'
import { PROVIDER_BINARIES, type ProviderId } from '@adamant/contract'

/**
 * Where a coding-agent CLI is installed. Shared by the desktop detector and `findCli`, so a
 * Windows install location is not added in one place and missed in the other.
 */

type Env = Record<string, string | undefined>

function pathEntry(dir: string): string {
  let value = dir.trim().replace(/[\\/]+$/, '')
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value
      .slice(1, -1)
      .trim()
      .replace(/[\\/]+$/, '')
  }
  if (value.length === 0) return ''
  // `C:` is not a directory. The slash is what makes it the drive root.
  if (/^[A-Za-z]:$/.test(value)) return `${value}\\`
  return value
}

/** PATH entries on Windows often mix separators, quotes, and a trailing slash. */
export function normalizeWinDir(dir: string): string {
  const entry = pathEntry(dir)
  if (entry.length === 0) return ''
  const normalized = win32.normalize(entry)
  if (normalized === '.' || normalized.length === 0) return ''
  const root = win32.parse(normalized).root
  if (root.length > 0 && normalized.toLowerCase() === root.toLowerCase()) return root
  return normalized.replace(/[\\/]+$/, '')
}

function defined(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (trimmed === undefined || trimmed.length === 0) return undefined
  return trimmed
}

function windowsInstallDirs(env: Env, home: string): string[] {
  const appData = defined(env.APPDATA) ?? (home.length > 0 ? `${home}\\AppData\\Roaming` : '')
  const local = defined(env.LOCALAPPDATA) ?? (home.length > 0 ? `${home}\\AppData\\Local` : '')
  const programFiles = defined(env.ProgramFiles) ?? 'C:\\Program Files'
  const scoop = defined(env.SCOOP)
  // A Start Menu launch keeps the logon PATH, so an installer that only appends a user PATH
  // entry is invisible until the next logon. These are the directories those installers write:
  // npm shims, native Claude, WinGet (per-user and machine), Scoop, the older Claude layout,
  // Codex's standalone CLI and app, and Cursor's Windows agent installer.
  return [
    appData.length > 0 ? `${appData}\\npm` : '',
    home.length > 0 ? `${home}\\.local\\bin` : '',
    home.length > 0 ? `${home}\\.claude\\local` : '',
    local.length > 0 ? `${local}\\Microsoft\\WinGet\\Links` : '',
    `${programFiles}\\WinGet\\Links`,
    scoop !== undefined ? `${scoop}\\shims` : home.length > 0 ? `${home}\\scoop\\shims` : '',
    local.length > 0 ? `${local}\\Programs\\claude` : '',
    local.length > 0 ? `${local}\\Programs\\claude\\bin` : '',
    local.length > 0 ? `${local}\\Programs\\OpenAI\\Codex\\bin` : '',
    local.length > 0 ? `${local}\\OpenAI\\Codex\\bin` : '',
    local.length > 0 ? `${local}\\cursor-agent` : '',
    local.length > 0 ? `${local}\\Programs\\cursor\\resources\\app\\bin` : '',
  ].filter((dir) => dir.length > 0)
}

/** PATH, then the install directories a GUI launch leaves out. */
export function cliSearchDirs(env: Env, home: string, platform: string): string[] {
  const separator = platform === 'win32' ? ';' : ':'
  const fromPath = (env.PATH ?? env.Path ?? '')
    .split(separator)
    .map((dir) => (platform === 'win32' ? normalizeWinDir(dir) : pathEntry(dir)))
    .filter((dir) => dir.length > 0)
  const profile = home.trim()
  const extra =
    platform === 'win32'
      ? windowsInstallDirs(env, profile).map((dir) => normalizeWinDir(dir))
      : [
          profile.length > 0 ? `${profile}/.local/bin` : '',
          profile.length > 0 ? `${profile}/.claude/local` : '',
          '/opt/homebrew/bin',
          '/usr/local/bin',
        ].filter((dir) => dir.length > 0)
  return [...new Set([...fromPath, ...extra.filter((dir) => dir.length > 0)])]
}

/** HOME when it is set, otherwise the Windows profile. An empty HOME is not a directory. */
export function cliHome(env: Env, fallback: string): string {
  const home = env.HOME?.trim()
  if (home) return home
  const profile = env.USERPROFILE?.trim()
  if (profile) return profile
  return fallback
}

/** A native binary first: it starts directly, where an npm shim has to be resolved to its script. */
export function providerBinaryNames(id: ProviderId, platform: string): string[] {
  const base = PROVIDER_BINARIES[id]
  return platform === 'win32' ? [`${base}.exe`, `${base}.cmd`, base] : [base]
}

/**
 * Cursor's installer names the CLI `agent.exe` inside its own directory. That name is not
 * searched on PATH: an unrelated `agent` earlier on PATH would be picked up as Cursor.
 * On Windows that directory is %LOCALAPPDATA%\cursor-agent. Some installs also copy
 * agent.exe into ~\.local\bin.
 */
function cursorInstallDir(dir: string): boolean {
  const folder = normalizeWinDir(dir)
  return (
    /(?:^|[\\/])\.local[\\/]bin$/i.test(folder) ||
    /[\\/]resources[\\/]app[\\/]bin$/i.test(folder) ||
    /(?:^|[\\/])cursor-agent$/i.test(folder)
  )
}

export function candidateBinaryNames(
  id: ProviderId,
  platform: string,
  dir: string,
): readonly string[] {
  const names = providerBinaryNames(id, platform)
  if (id === 'cursor' && platform === 'win32' && cursorInstallDir(dir)) {
    return [...names, 'agent.exe', 'agent.cmd']
  }
  return names
}

/**
 * The first candidate `exists` accepts. Windows candidates are normalized before the check so a
 * quoted or mixed-separator PATH entry still matches the file that is installed. `joinUnix` is
 * the desktop detector's string join, or `path.join` for `findCli`, and is not used on Windows.
 */
export function resolveProviderBinary(
  id: ProviderId,
  dirs: readonly string[],
  platform: string,
  exists: (path: string) => boolean,
  joinUnix: (dir: string, name: string) => string,
): string | null {
  for (const dir of dirs) {
    const folder = platform === 'win32' ? normalizeWinDir(dir) : dir
    if (folder.length === 0) continue
    for (const name of candidateBinaryNames(id, platform, folder)) {
      const candidate = platform === 'win32' ? win32.join(folder, name) : joinUnix(folder, name)
      if (exists(candidate)) return candidate
    }
  }
  return null
}

/**
 * Whether this file can be started. Windows has no Unix execute bit. Node defines `X_OK` as
 * `F_OK` there, which only means the path exists and is also true of a directory, so a regular
 * file is the check. `.exe`, `.cmd`, and `.bat` need no mode bit.
 */
export function isProviderBinary(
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
