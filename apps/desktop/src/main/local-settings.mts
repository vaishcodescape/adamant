// `import type`, not inline `type` names, for the same reason as validate.mts: the tests run this
// file without a bundler.
import type { ChromeColors, LocalSettingsSnapshot } from '@adamant/desktop-contract'

/**
 * The renderer's persisted stores and the window's last theme colours, kept by main in one JSON
 * file in `userData`. These functions are pure over the parsed document so they can be tested
 * without Electron; `local-settings-file.ts` does the IO.
 */
export interface LocalSettingsDocument {
  version: 1
  stores: LocalSettingsSnapshot
  chrome: ChromeColors | null
}

export const EMPTY_LOCAL_SETTINGS: LocalSettingsDocument = { version: 1, stores: {}, chrome: null }

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Hex, or the rgb()/rgba() form `getComputedStyle` resolves a theme token to. Nothing else. */
export function isChromeColor(color: unknown): color is string {
  if (typeof color !== 'string') return false
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(color)) return true
  const rgb =
    /^(rgb|rgba)\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*((?:\d+(?:\.\d+)?|\.\d+)))?\s*\)$/i.exec(
      color,
    )
  if (rgb === null || rgb.slice(2, 5).some((channel) => Number(channel) > 255)) return false
  const alpha = rgb[5]
  return rgb[1]?.toLowerCase() === 'rgba'
    ? alpha !== undefined && Number(alpha) <= 1
    : alpha === undefined
}

export function chromeColors(value: unknown): ChromeColors {
  if (!isRecord(value)) throw new Error('Invalid window colours')
  const { color, symbolColor, themeSource } = value
  if (!isChromeColor(color) || !isChromeColor(symbolColor)) {
    throw new Error('Window colours must be hex or rgb() values')
  }
  if (themeSource !== 'system' && themeSource !== 'light' && themeSource !== 'dark') {
    throw new Error('Invalid theme source')
  }
  return { color, symbolColor, themeSource }
}

/** The key and value of one `app:set-local-settings` call, or an error safe to show. */
export function localSettingEntry(
  key: unknown,
  value: unknown,
  allowedKeys: readonly string[],
  maxLength: number,
): { key: string; value: string | null } {
  if (typeof key !== 'string' || !allowedKeys.includes(key)) {
    throw new Error('Unknown local settings key')
  }
  if (value === null) return { key, value: null }
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new Error('Local settings value is too large or not text')
  }
  return { key, value }
}

/**
 * Whatever the file holds, as a document this build can use. A corrupt or foreign file loses
 * only the parts that do not check out; it never stops the app from starting.
 */
export function parseLocalSettings(
  raw: string | null,
  allowedKeys: readonly string[],
  maxLength: number,
): LocalSettingsDocument {
  if (raw === null) return EMPTY_LOCAL_SETTINGS
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return EMPTY_LOCAL_SETTINGS
  }
  if (!isRecord(parsed)) return EMPTY_LOCAL_SETTINGS
  const stores: Record<string, string> = {}
  if (isRecord(parsed.stores)) {
    for (const [key, value] of Object.entries(parsed.stores)) {
      if (allowedKeys.includes(key) && typeof value === 'string' && value.length <= maxLength) {
        stores[key] = value
      }
    }
  }
  let chrome: ChromeColors | null
  try {
    chrome =
      parsed.chrome === null || parsed.chrome === undefined ? null : chromeColors(parsed.chrome)
  } catch {
    chrome = null
  }
  return { version: 1, stores, chrome }
}

export function withStoreValue(
  document: LocalSettingsDocument,
  key: string,
  value: string | null,
): LocalSettingsDocument {
  const stores: Record<string, string> = { ...document.stores }
  if (value === null) delete stores[key]
  else stores[key] = value
  return { ...document, stores }
}
