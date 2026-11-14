// What a page in a browser tab may do by itself. The page is hostile content: it gets the open
// web and nothing of the app. Declared against slices of Electron's types, as harden.mts is, so
// the policy can be exercised without an Electron runtime.
import { externalUrl } from '@adamant/desktop-contract'

/**
 * How long after a click or a key press a page may still open a tab. Sign-in flows open theirs
 * after a short round trip; a page that waits longer than this is opening one on its own.
 */
export const TAB_OPEN_GESTURE_WINDOW_MS = 1_000

/** Input that counts as the person acting on the page. Moves, wheels and key releases do not. */
const ACTIVATING_INPUT: ReadonlySet<string> = new Set([
  'mouseDown',
  'mouseUp',
  'keyDown',
  'rawKeyDown',
  'char',
  'touchStart',
  'touchEnd',
  'gestureTap',
  'pointerDown',
  'pointerUp',
])

interface Preventable {
  preventDefault(): void
}

/** The slice of `Electron.WebContents` the tab policy touches. */
export interface TabContents {
  on(
    event: 'will-navigate',
    listener: (details: Preventable & { url?: string }, url: string) => void,
  ): unknown
  on(
    event: 'will-redirect',
    listener: (details: Preventable & { url: string; isMainFrame: boolean }) => void,
  ): unknown
  on(
    event: 'will-frame-navigate',
    listener: (details: Preventable & { url: string; isMainFrame: boolean }) => void,
  ): unknown
  on(event: 'will-prevent-unload', listener: (event: Preventable) => void): unknown
  on(event: 'will-attach-webview', listener: (event: Preventable) => void): unknown
  on(event: 'input-event', listener: (event: unknown, input: { type: string }) => void): unknown
  setWindowOpenHandler(
    handler: (details: { url: string; disposition: string }) => { action: 'deny' },
  ): void
}

/** The slice of `Electron.Session` the tab policy touches beyond harden.mts's permissions. */
export interface TabSession {
  setDevicePermissionHandler(handler: () => boolean): void
  on(event: 'will-download', listener: (event: Preventable) => void): unknown
}

export interface TabPolicyHooks {
  /** A page asked for `href` (http or https) in a new tab, just after the person acted on it. */
  openTab(href: string, foreground: boolean): void
  /** Something a page asked for was refused. `scheme` is all of the URL that is safe to log. */
  refused(what: string, scheme: string): void
  now(): number
}

/**
 * Whether a page may take a frame to `url` by itself: a link, a script, a redirect. The top
 * frame is held to http and https. A subframe may also sit on the two empty documents pages
 * create frames with, which carry no content of their own.
 */
export function pageMayNavigate(url: string, isMainFrame: boolean): boolean {
  if (externalUrl(url) !== null) return true
  return !isMainFrame && (url === 'about:blank' || url === 'about:srcdoc')
}

/**
 * The scheme of a refused URL. For `javascript:` and `data:` everything after the colon is the
 * payload, so the scheme is the only part that may reach a log.
 */
export function schemeOf(url: string): string {
  try {
    return new URL(url).protocol
  } catch {
    return 'unparseable'
  }
}

/**
 * Installs the policy on one tab's contents. The app window's guard (harden.mts) sends every
 * navigation to the system browser; a tab is a browser, so its pages do navigate, but only to
 * http and https, and they never get a window of their own.
 */
export function governTabContents(contents: TabContents, hooks: TabPolicyHooks): void {
  const refuseUnlessWeb = (
    details: Preventable,
    url: string,
    isMainFrame: boolean,
    what: string,
  ) => {
    if (pageMayNavigate(url, isMainFrame)) return
    details.preventDefault()
    hooks.refused(what, schemeOf(url))
  }

  // Three events, because `will-navigate` covers neither a server redirect nor a subframe:
  // a 302 into `file:` or an `<iframe>` on another app's scheme would otherwise get through.
  contents.on('will-navigate', (details, url) => {
    refuseUnlessWeb(details, details.url ?? url, true, 'navigation')
  })
  contents.on('will-redirect', (details) => {
    refuseUnlessWeb(details, details.url, details.isMainFrame, 'redirect')
  })
  contents.on('will-frame-navigate', (details) => {
    refuseUnlessWeb(details, details.url, details.isMainFrame, 'frame navigation')
  })

  // A page that answers `beforeunload` would otherwise hold its tab on itself: Electron cancels
  // the navigation without asking anyone. Preventing the event lets the person leave.
  contents.on('will-prevent-unload', (event) => event.preventDefault())
  // `<webview>` is off for tabs already; a page must not be able to embed a guest regardless.
  contents.on('will-attach-webview', (event) => event.preventDefault())

  // Electron does not say whether `window.open` came from a click, so main keeps its own record
  // of real input and spends it: one click opens at most one tab.
  let lastInputAt: number | null = null
  contents.on('input-event', (_event, input) => {
    if (ACTIVATING_INPUT.has(input.type)) lastInputAt = hooks.now()
  })

  contents.setWindowOpenHandler(({ url, disposition }) => {
    const href = externalUrl(url)
    const inputAt = lastInputAt
    lastInputAt = null
    if (href === null) {
      hooks.refused('new tab', schemeOf(url))
    } else if (inputAt === null || hooks.now() - inputAt > TAB_OPEN_GESTURE_WINDOW_MS) {
      hooks.refused('new tab without a click', schemeOf(url))
    } else {
      hooks.openTab(href, disposition !== 'background-tab')
    }
    // Always denied: the tab manager opens the page in a view it owns. Allowing here would
    // hand the page a real window.
    return { action: 'deny' }
  })
}

/**
 * The parts of the tab session's policy that harden.mts's `denyPermissions` does not cover:
 * no USB, HID or serial device is ever granted, and nothing a page offers is saved to disk.
 */
export function refuseDevicesAndDownloads(session: TabSession): void {
  session.setDevicePermissionHandler(() => false)
  // Preventing the event cancels the download before a byte reaches the disk.
  session.on('will-download', (event) => event.preventDefault())
}
