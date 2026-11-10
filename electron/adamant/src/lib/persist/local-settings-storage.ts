// Adamant's storage for Traycer's persisted zustand stores. Traycer writes them to localStorage;
// here main owns the file (a JSON document in userData), so the renderer keeps a synchronous
// in-memory copy seeded once at boot and writes changes back over `app:set-local-settings`.
// Zustand's `persist` reads its storage synchronously during `create()`, which is why the seed
// must land before any store module is imported (see main.tsx).

import { type AdamantApi, type LocalSettingsKey, LOCAL_SETTINGS_KEYS } from '@adamant/shared'

const values = new Map<string, string>()
const pending = new Map<LocalSettingsKey, string | null>()
let flushTimer: ReturnType<typeof setTimeout> | null = null
let bridge: Pick<AdamantApi, 'setLocalSetting'> | null = null

// A side-strip resize or a theme-editor drag writes on every frame; one write per quiet
// interval is enough for main, which only needs the value the user settled on.
const FLUSH_DELAY_MS = 250

function isKey(key: string): key is LocalSettingsKey {
  return LOCAL_SETTINGS_KEYS.some((candidate) => candidate === key)
}

function flush(): void {
  flushTimer = null
  const entries = [...pending]
  pending.clear()
  for (const [key, value] of entries) {
    if (bridge) {
      bridge.setLocalSetting(key, value).catch((error: unknown) => {
        console.error('[adamant] could not save local settings', key, error)
      })
      continue
    }
    // Plain browser (vite dev without Electron): keep the preview's choices across reloads.
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch {
      // Storage is optional in the preview.
    }
  }
}

function schedule(key: LocalSettingsKey, value: string | null): void {
  pending.set(key, value)
  if (flushTimer === null) flushTimer = setTimeout(flush, FLUSH_DELAY_MS)
}

/** Seeds the in-memory copy. Call once, before any persisted store is created. */
export function seedLocalSettings(
  snapshot: Readonly<Record<string, string>>,
  writer: Pick<AdamantApi, 'setLocalSetting'> | null,
): void {
  bridge = writer
  values.clear()
  for (const [key, value] of Object.entries(snapshot)) {
    if (isKey(key)) values.set(key, value)
  }
}

/** The preview's seed when there is no main process to ask. */
export function readBrowserLocalSettings(): Record<string, string> {
  const snapshot: Record<string, string> = {}
  try {
    for (const key of LOCAL_SETTINGS_KEYS) {
      const value = localStorage.getItem(key)
      if (value !== null) snapshot[key] = value
    }
  } catch {
    // Storage is optional in the preview.
  }
  return snapshot
}

/** Synchronous, so it satisfies zustand's `StateStorage` and direct reads alike. */
export interface SyncStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const localSettingsStorage: SyncStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => {
    if (!isKey(key) || values.get(key) === value) return
    values.set(key, value)
    schedule(key, value)
  },
  removeItem: (key) => {
    if (!isKey(key) || !values.has(key)) return
    values.delete(key)
    schedule(key, null)
  },
}
