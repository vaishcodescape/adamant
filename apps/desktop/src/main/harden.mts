import { externalUrl } from '@adamant/desktop-contract'

/**
 * The slice of `Electron.WebContents` the navigation guard touches. Declared
 * structurally so the policy can be exercised without an Electron runtime.
 */
export interface GuardedContents {
  getURL(): string
  on(
    event: 'will-navigate',
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown
  on(
    event: 'will-frame-navigate',
    listener: (details: { preventDefault(): void; url: string; isMainFrame: boolean }) => void,
  ): unknown
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void
}

/** The slice of `Electron.Session` the permission policy touches. */
export interface GuardedSession {
  setPermissionRequestHandler(
    handler: (
      contents: unknown,
      permission: string,
      callback: (permissionGranted: boolean) => void,
    ) => void,
  ): void
  setPermissionCheckHandler(handler: (contents: unknown, permission: string) => boolean): void
}

/**
 * Renderer content must never be able to navigate the app frame elsewhere or
 * spawn unaudited windows; external links go to the user's real browser.
 */
export function guardNavigation(
  contents: GuardedContents,
  openExternal: (href: string) => Promise<void>,
): void {
  const leaveForBrowser = (url: string) => {
    const href = externalUrl(url)
    if (!href) return
    openExternal(href).catch((cause: unknown) => {
      console.error(`Could not open ${href} in the browser`, cause)
    })
  }

  contents.on('will-navigate', (event, url) => {
    if (url === contents.getURL()) return
    event.preventDefault()
    leaveForBrowser(url)
  })

  // `will-navigate` only covers the main frame. The CSP already pins frames
  // to 'self' and the renderer has none, so nothing legitimate is lost by
  // refusing every subframe navigation outright. DevTools is Chromium's own
  // document (also seen by `web-contents-created`) and is left alone.
  contents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame || contents.getURL().startsWith('devtools://')) return
    details.preventDefault()
  })

  contents.setWindowOpenHandler(({ url }) => {
    leaveForBrowser(url)
    return { action: 'deny' }
  })
}

/**
 * Electron grants every permission request (camera, microphone, geolocation,
 * notifications, …) unless a handler says otherwise, and does so without a
 * prompt. The renderer needs none of them.
 */
export function denyPermissions(session: GuardedSession): void {
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
}

/** What Electron says about a permission request: who asks, and for a media request, for what. */
export interface PermissionRequestDetails {
  readonly requestingUrl?: string
  readonly mediaTypes?: ReadonlyArray<string>
}

/** What Electron says when a page only checks whether it holds a permission. */
export interface PermissionCheckDetails {
  readonly requestingUrl?: string
  readonly mediaType?: string
}

/** The slice of `Electron.Session` the microphone policy touches, with the details it reads. */
export interface MicrophoneSession {
  setPermissionRequestHandler(
    handler: (
      contents: unknown,
      permission: string,
      callback: (permissionGranted: boolean) => void,
      details: PermissionRequestDetails,
    ) => void,
  ): void
  setPermissionCheckHandler(
    handler: (
      contents: unknown,
      permission: string,
      requestingOrigin: string,
      details: PermissionCheckDetails,
    ) => boolean,
  ): void
}

/**
 * Whether a request is the composer asking for the microphone: `media` for audio alone (never a
 * camera or a screen) from one of the app's own pages. Everything else stays refused.
 */
export function isMicrophoneRequest(
  permission: string,
  details: PermissionRequestDetails,
  isAppPage: (url: string) => boolean,
): boolean {
  const types = details.mediaTypes ?? []
  return (
    permission === 'media' &&
    types.length > 0 &&
    types.every((type) => type === 'audio') &&
    details.requestingUrl !== undefined &&
    isAppPage(details.requestingUrl)
  )
}

/**
 * The app window's session: every permission is refused as before, except the microphone for the
 * app's own pages, which voice input in the composer records with. The browser tabs' session keeps
 * `denyPermissions`, so a website can never reach the microphone through Adamant.
 */
export function allowMicrophoneOnly(
  session: MicrophoneSession,
  isAppPage: (url: string) => boolean,
): void {
  session.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(isMicrophoneRequest(permission, details, isAppPage)),
  )
  session.setPermissionCheckHandler(
    (_contents, permission, requestingOrigin, details) =>
      permission === 'media' &&
      details.mediaType === 'audio' &&
      isAppPage(details.requestingUrl ?? requestingOrigin),
  )
}

/**
 * Whether `url` is one of the app's own renderer pages: the dev server's origin while developing,
 * or the bundled renderer folder on disk. Matched by origin or by path, never by prefix text, so
 * `http://localhost:5173.evil.test` or a file elsewhere on disk is not mistaken for the app.
 */
export function appPageMatcher(
  devServerUrl: string | null,
  rendererFileUrl: string,
): (url: string) => boolean {
  const rendererDir = new URL('.', rendererFileUrl)
  return (url) => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return false
    }
    if (devServerUrl !== null && parsed.origin === new URL(devServerUrl).origin) return true
    if (parsed.protocol !== 'file:') return false
    // A check can carry only the file origin ("file:///"); the app window is the only file page
    // in this session, since browser tabs live in their own.
    if (parsed.pathname === '/' || parsed.pathname === '') return true
    return parsed.pathname.startsWith(rendererDir.pathname)
  }
}
