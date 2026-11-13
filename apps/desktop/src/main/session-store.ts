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

let cached: string | null = null

export async function loadToken(): Promise<string | null> {
  if (cached) return cached
  if (!safeStorage.isEncryptionAvailable()) return null
  try {
    cached = safeStorage.decryptString(await readFile(sessionFile()))
    return cached
  } catch {
    // Missing, unreadable or encrypted by another user: treat as signed out.
    return null
  }
}

export async function saveToken(token: string): Promise<void> {
  cached = token
  if (!safeStorage.isEncryptionAvailable()) return
  const file = sessionFile()
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, safeStorage.encryptString(token), { mode: 0o600 })
}

export async function clearToken(): Promise<void> {
  cached = null
  await rm(sessionFile(), { force: true })
}
