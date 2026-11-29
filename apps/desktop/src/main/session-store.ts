import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, safeStorage } from 'electron'

/**
 * Keeps the API session token in main, encrypted with the OS keychain
 * (DPAPI on Windows, Keychain on macOS, libsecret on Linux). It never reaches
 * the renderer. Where the OS offers no encryption the token lives in memory
 * only and sign-in lasts until the app quits.
 */
const sessionFile = () => join(app.getPath('userData'), 'session.bin')

let cached: string | null | undefined
let diskWrite = Promise.resolve()

function updateDisk<Result>(update: () => Promise<Result>): Promise<Result> {
  const result = diskWrite.then(update)
  diskWrite = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

async function readStoredToken(): Promise<string | null> {
  if (!safeStorage.isEncryptionAvailable()) return null
  try {
    return safeStorage.decryptString(await readFile(sessionFile()))
  } catch {
    // Missing, unreadable or encrypted by another user: treat as signed out.
    return null
  }
}

export async function loadToken(): Promise<string | null> {
  if (cached !== undefined) return cached
  const stored = await readStoredToken()
  if (cached === undefined && stored !== null) cached = stored
  return cached ?? null
}

export function saveToken(token: string): Promise<void> {
  cached = token
  return updateDisk(async () => {
    if (!safeStorage.isEncryptionAvailable()) return
    const file = sessionFile()
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, safeStorage.encryptString(token), { mode: 0o600 })
  })
}

/** Clears the current session immediately and returns its token for server-side revocation. */
export function clearToken(): Promise<string | null> {
  const previous = cached
  cached = null
  return updateDisk(async () => {
    const token = previous === undefined ? await readStoredToken() : previous
    await rm(sessionFile(), { force: true })
    return token
  })
}
