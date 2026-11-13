import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import {
  LOCAL_SETTINGS_KEYS,
  LOCAL_SETTING_MAX_LENGTH,
  type ChromeColors,
  type LocalSettingsSnapshot,
} from '@adamant/desktop-contract'
import {
  EMPTY_LOCAL_SETTINGS,
  parseLocalSettings,
  withStoreValue,
  type LocalSettingsDocument,
} from './local-settings.mjs'

let document: LocalSettingsDocument | null = null
let writeTimer: ReturnType<typeof setTimeout> | null = null

// The renderer already coalesces its writes; this only keeps a burst of different stores (a theme
// change touches two) from becoming several file writes.
const WRITE_DELAY_MS = 300

function filePath(): string {
  return join(app.getPath('userData'), 'local-settings.json')
}

function load(): LocalSettingsDocument {
  if (document) return document
  let raw: string | null
  try {
    raw = readFileSync(filePath(), 'utf8')
  } catch {
    raw = null
  }
  document = parseLocalSettings(raw, LOCAL_SETTINGS_KEYS, LOCAL_SETTING_MAX_LENGTH)
  return document
}

function writeNow(): void {
  writeTimer = null
  const path = filePath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    // Write then rename, so a crash mid-write leaves the previous file rather than half a file.
    writeFileSync(`${path}.tmp`, JSON.stringify(document ?? EMPTY_LOCAL_SETTINGS))
    renameSync(`${path}.tmp`, path)
  } catch (cause) {
    console.error('Could not save local settings', cause)
  }
}

function scheduleWrite(): void {
  if (writeTimer === null) writeTimer = setTimeout(writeNow, WRITE_DELAY_MS)
}

export function getLocalSettingsSnapshot(): LocalSettingsSnapshot {
  return load().stores
}

export function setLocalSettingValue(key: string, value: string | null): void {
  document = withStoreValue(load(), key, value)
  scheduleWrite()
}

export function savedChromeColors(): ChromeColors | null {
  return load().chrome
}

export function saveChromeColors(colors: ChromeColors): void {
  const current = load().chrome
  if (
    current?.color === colors.color &&
    current.symbolColor === colors.symbolColor &&
    current.themeSource === colors.themeSource
  ) {
    return
  }
  document = { ...load(), chrome: colors }
  scheduleWrite()
}

/** Called on quit so a write still waiting on its timer is not lost. */
export function flushLocalSettings(): void {
  if (writeTimer === null) return
  clearTimeout(writeTimer)
  writeNow()
}
