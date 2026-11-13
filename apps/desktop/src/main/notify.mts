// `import type` only: the tests run this file without a bundler (see validate.mts).
import type { DesktopNotification } from '@adamant/desktop-contract'

/**
 * What a notification request from the renderer may carry. Kept free of Electron so the checks
 * on what the renderer sends can be tested.
 */

/** The longest title and body handed to the operating system; longer text ends in an ellipsis. */
export const NOTIFICATION_TITLE_LIMIT = 80
export const NOTIFICATION_BODY_LIMIT = 240
const RUN_ID_LIMIT = 200

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** One line of plain text: no control characters, no newlines, single spaces, a length cap. */
function line(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null
  const clean = value
    // eslint-disable-next-line no-control-regex -- stripping them is the point
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (clean.length === 0) return null
  // By code point, so the cut never lands inside a surrogate pair.
  const characters = Array.from(clean)
  if (characters.length <= limit) return clean
  return `${characters
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`
}

/**
 * What the renderer asked to show, as something safe to hand to the operating system. The
 * renderer is untrusted, so the title and body are reduced to capped plain text. A request with
 * no title, or with a run id that is not one, is refused: there is nothing sensible to show or
 * to open for it.
 */
export function parseDesktopNotification(value: unknown): DesktopNotification {
  if (!isObject(value)) throw new Error('Invalid notification')
  const title = line(value.title, NOTIFICATION_TITLE_LIMIT)
  if (title === null) throw new Error('A notification needs a title')
  const { runId } = value
  if (runId !== null && runId !== undefined) {
    if (typeof runId !== 'string' || runId.length === 0 || runId.length > RUN_ID_LIMIT) {
      throw new Error('Invalid run id')
    }
  }
  return {
    title,
    body: line(value.body, NOTIFICATION_BODY_LIMIT) ?? '',
    runId: typeof runId === 'string' ? runId : null,
  }
}

/** The most notifications shown in any one minute. The watcher raises a handful at most. */
export const NOTIFICATIONS_PER_MINUTE = 12
const MINUTE_MS = 60_000

/**
 * When the notifications of the last minute were shown, with `now` added if one more is
 * allowed. The renderer is untrusted, and a notification is the one thing here that reaches
 * outside the window, so a runaway or hostile page cannot fill the screen with them.
 */
export function admitNotification(
  shownAt: readonly number[],
  now: number,
): { allowed: boolean; shownAt: number[] } {
  const recent = shownAt.filter((at) => now - at < MINUTE_MS && at <= now)
  if (recent.length >= NOTIFICATIONS_PER_MINUTE) return { allowed: false, shownAt: recent }
  return { allowed: true, shownAt: [...recent, now] }
}

/**
 * The operating system's own notification settings page, or null where there is no address for
 * one. Chosen here, never supplied by the renderer, because it is not a web address and so does
 * not pass the check every other link leaves the app through.
 */
export function notificationSettingsUrl(platform: string): string | null {
  switch (platform) {
    case 'darwin':
      return 'x-apple.systempreferences:com.apple.Notifications-Settings.extension'
    case 'win32':
      return 'ms-settings:notifications'
    default:
      return null
  }
}
