// `import type` only: the tests run this file without a bundler (see validate.mts). The ids are
// repeated here for that reason; `app-icon.test.ts` holds them equal to the contract's.
import type { AppIconId } from '@adamant/desktop-contract'

export const APP_ICON_ID_LIST: readonly AppIconId[] = [
  'steel',
  'aurora',
  'chrome',
  'neon',
  'starburst',
  'mono',
]

const isAppIconId = (value: unknown): value is AppIconId =>
  APP_ICON_ID_LIST.some((id) => id === value)

/** For a request: anything but a known id is refused. */
export function requireAppIconId(value: unknown): AppIconId {
  if (!isAppIconId(value)) throw new Error('Unknown app icon')
  return value
}

/** For the saved choice: a missing, damaged or outdated file means the default icon. */
export function savedAppIconId(raw: string | null, fallback: AppIconId): AppIconId {
  if (raw === null) return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    const id =
      typeof parsed === 'object' && parsed !== null ? (parsed as { id?: unknown }).id : null
    return isAppIconId(id) ? id : fallback
  } catch {
    return fallback
  }
}
