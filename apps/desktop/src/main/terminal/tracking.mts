/**
 * What a terminal is called comes from two facts main reads about its shell: the folder it is
 * in and the program in its foreground. Both are only ever shown. A folder found here is never
 * used to start anything, since a program can print whatever it likes.
 */

const MAX_PATH_LENGTH = 4096
const MAX_PROCESS_NAME_LENGTH = 64

const OSC7_START = '\x1b]7;'
// An unfinished sequence is carried into the next chunk only while it is this short, so output
// that happens to contain the introducer cannot make the carry grow.
const MAX_CARRY = 2048

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** The folder in a `file://host/path` URL, as shells put it in OSC 7; null for anything else. */
export function pathFromFileUrl(url: string, platform: string): string | null {
  if (!url.startsWith('file://')) return null
  const rest = url.slice('file://'.length)
  const slash = rest.indexOf('/')
  if (slash === -1) return null
  let path: string
  try {
    path = decodeURIComponent(rest.slice(slash))
  } catch {
    return null
  }
  if (platform === 'win32') {
    // `file:///C:/Users/a` names `C:\Users\a`.
    if (!/^\/[A-Za-z]:\//.test(path)) return null
    path = path.slice(1).replaceAll('/', '\\')
  }
  if (path.length === 0 || path.length > MAX_PATH_LENGTH || hasControlCharacter(path)) return null
  return path
}

export interface CwdScanner {
  /** The last folder the shell reported in this chunk, or null when it reported none. */
  scan(chunk: string): string | null
}

/**
 * Reads the OSC 7 sequences a shell prints to say where it is (`ESC ] 7 ; file://host/path`,
 * ended by BEL or ESC \). A sequence split across two chunks is still found.
 */
export function createCwdScanner(platform: string): CwdScanner {
  let carry = ''

  return {
    scan(chunk) {
      const text = carry.length > 0 ? carry + chunk : chunk
      carry = ''
      let found: string | null = null
      let from = 0
      for (;;) {
        const start = text.indexOf(OSC7_START, from)
        if (start === -1) break
        const bodyStart = start + OSC7_START.length
        const bell = text.indexOf('\x07', bodyStart)
        const terminator = text.indexOf('\x1b\\', bodyStart)
        const end = bell === -1 ? terminator : terminator === -1 ? bell : Math.min(bell, terminator)
        if (end === -1) {
          const unfinished = text.slice(start)
          carry = unfinished.length <= MAX_CARRY ? unfinished : ''
          return found
        }
        found = pathFromFileUrl(text.slice(bodyStart, end), platform) ?? found
        from = end + 1
      }
      // The chunk can also end partway through the introducer itself.
      for (let length = OSC7_START.length - 1; length > 0; length -= 1) {
        const prefix = OSC7_START.slice(0, length)
        if (text.endsWith(prefix)) {
          carry = prefix
          break
        }
      }
      return found
    },
  }
}

/** The folder in `lsof -a -d cwd -Fn -p <pid>` output: the field that starts with `n`. */
export function parseLsofCwd(stdout: string): string | null {
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('n/')) continue
    const path = line.slice(1)
    return path.length <= MAX_PATH_LENGTH && !hasControlCharacter(path) ? path : null
  }
  return null
}

/**
 * A foreground program's name as it is shown: no folder, no `.exe`, and without the dash a
 * login shell carries in front of its own name. Null when there is nothing to show.
 */
export function foregroundProcessName(
  raw: string | null | undefined,
  platform: string,
): string | null {
  if (raw === null || raw === undefined) return null
  let name = raw.split(/[\\/]/).pop() ?? ''
  if (platform === 'win32') name = name.replace(/\.exe$/i, '')
  name = name.replace(/^-+/, '').trim()
  if (name.length === 0 || name.length > MAX_PROCESS_NAME_LENGTH || hasControlCharacter(name)) {
    return null
  }
  return name
}
