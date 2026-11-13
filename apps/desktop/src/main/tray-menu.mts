// `import type` only: the tests run this file without a bundler (see validate.mts).
import type { TrayCommand, TrayHeal, TrayIndicator, TrayState } from '@adamant/desktop-contract'

/**
 * The menu-bar menu as plain data: a primary action, the recent items with
 * the overflow folded into "More", quick actions, the signed-in identity beside Sign Out, and
 * Quit on its own at the bottom. Text only, as native menus are. Kept free of Electron so the
 * layout and the checks on what the renderer sends can be tested.
 */

/** Heals shown inline; any beyond this fold into a "More" submenu. */
export const TRAY_HEAL_PRIMARY_LIMIT = 5
/** The most heals the menu keeps at all. */
const TRAY_HEAL_LIMIT = 20
const TEXT_LIMIT = 200

export type TrayAction =
  | { kind: 'show' }
  | { kind: 'command'; command: TrayCommand }
  | { kind: 'open-logs' }
  | { kind: 'quit' }

export type TrayMenuItem =
  | { type: 'separator' }
  | {
      type: 'item'
      label: string
      enabled: boolean
      action: TrayAction | null
      submenu: TrayMenuItem[] | null
    }

export const EMPTY_TRAY_STATE: TrayState = {
  heals: [],
  indicator: 'idle',
  needsYouCount: 0,
  auth: 'signed-out',
  account: null,
  statusLine: null,
}

const INDICATORS: readonly TrayIndicator[] = ['idle', 'working', 'attention']
const AUTH_STATES: readonly TrayState['auth'][] = ['signed-in', 'signed-out', 'signing-in']

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** One line of menu text: no control characters, no newlines, and a length cap. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex -- stripping them is the point
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return clean.length === 0 ? null : clean.slice(0, TEXT_LIMIT)
}

function trayHeal(value: unknown): TrayHeal | null {
  if (!isObject(value)) return null
  const runId = text(value.runId)
  const title = text(value.title)
  if (runId === null || title === null) return null
  return { runId, title, subtitle: text(value.subtitle) ?? '' }
}

/**
 * What the renderer sent, as a state the menu can be built from. The renderer is untrusted, so
 * this never throws on a bad field: the field falls back to its empty value, and the menu still
 * offers Open and Quit.
 */
export function parseTrayState(value: unknown): TrayState {
  if (!isObject(value)) return EMPTY_TRAY_STATE
  const heals = Array.isArray(value.heals)
    ? value.heals
        .slice(0, TRAY_HEAL_LIMIT)
        .map(trayHeal)
        .filter((heal): heal is TrayHeal => heal !== null)
    : []
  const indicator = INDICATORS.find((candidate) => candidate === value.indicator) ?? 'idle'
  const auth = AUTH_STATES.find((candidate) => candidate === value.auth) ?? 'signed-out'
  const count = value.needsYouCount
  return {
    heals,
    indicator,
    needsYouCount:
      typeof count === 'number' && Number.isInteger(count) && count > 0 ? Math.min(count, 999) : 0,
    auth,
    account: auth === 'signed-in' ? text(value.account) : null,
    statusLine: text(value.statusLine),
  }
}

/** The icon's tooltip: the app's name, then what most needs saying. */
export function trayTooltip(state: TrayState): string {
  if (state.needsYouCount > 0) {
    const heals =
      state.needsYouCount === 1 ? '1 heal needs you' : `${state.needsYouCount} heals need you`
    return `Adamant: ${heals}`
  }
  if (state.indicator === 'working') return 'Adamant: working'
  return 'Adamant'
}

const item = (label: string, action: TrayAction | null, enabled = true): TrayMenuItem => ({
  type: 'item',
  label,
  enabled,
  action,
  submenu: null,
})

const SEPARATOR: TrayMenuItem = { type: 'separator' }

function healItem(heal: TrayHeal): TrayMenuItem {
  const label = heal.subtitle.length === 0 ? heal.title : `${heal.title}  ·  ${heal.subtitle}`
  return item(label, { kind: 'command', command: { kind: 'open-heal', runId: heal.runId } })
}

function healItems(state: TrayState): TrayMenuItem[] {
  if (state.auth !== 'signed-in') return []
  if (state.heals.length === 0) return [item('No recent heals', null, false)]
  const rest = state.heals.slice(TRAY_HEAL_PRIMARY_LIMIT)
  return [
    ...state.heals.slice(0, TRAY_HEAL_PRIMARY_LIMIT).map(healItem),
    ...(rest.length === 0
      ? []
      : [
          {
            type: 'item' as const,
            label: 'More',
            enabled: true,
            action: null,
            submenu: rest.map(healItem),
          },
        ]),
  ]
}

export function trayMenuItems(state: TrayState): TrayMenuItem[] {
  const signedIn = state.auth === 'signed-in'
  const heals = healItems(state)
  return [
    item('Open Adamant', { kind: 'show' }),
    // Starting a heal and the settings live in the signed-in window; before that there is only
    // the sign-in page to show.
    item('New Heal', { kind: 'command', command: { kind: 'new-heal' } }, signedIn),
    ...(heals.length === 0 ? [] : [SEPARATOR, ...heals]),
    ...(signedIn
      ? [item('All Heals…', { kind: 'command', command: { kind: 'open-history' } })]
      : []),
    SEPARATOR,
    item('Settings…', { kind: 'command', command: { kind: 'open-settings' } }, signedIn),
    ...(state.statusLine === null ? [] : [item(state.statusLine, null, false)]),
    item('Open Logs', { kind: 'open-logs' }),
    SEPARATOR,
    ...(signedIn && state.account !== null ? [item(state.account, null, false)] : []),
    item(
      signedIn ? 'Sign Out' : 'Sign In',
      { kind: 'command', command: { kind: signedIn ? 'sign-out' : 'sign-in' } },
      state.auth !== 'signing-in',
    ),
    SEPARATOR,
    item('Quit Adamant', { kind: 'quit' }),
  ]
}

/** Which icon file a platform's tray uses, and whether the OS tints it. */
export function trayIconFile(
  platform: string,
  systemUsesDarkColors: boolean,
): { readonly file: string; readonly template: boolean } {
  // macOS: black and alpha only, so AppKit inverts it for the menu bar it is on.
  if (platform === 'darwin') return { file: 'trayTemplate.png', template: true }
  // Windows follows the taskbar's theme, which can differ from the app's; Linux trays are dark.
  if (platform === 'win32' && !systemUsesDarkColors)
    return { file: 'tray-dark.png', template: false }
  return { file: 'tray.png', template: false }
}
