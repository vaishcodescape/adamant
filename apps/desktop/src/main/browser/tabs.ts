// The in-app browser's tabs. Each tab is a `WebContentsView` main creates, owns and draws over
// the window; the page in it is hostile content. It runs with no preload in its own session, so
// it has no bridge to main, no Node, and none of the app's cookies or storage. The renderer
// names a tab by the id issued here and never touches the page.
import { randomUUID } from 'node:crypto'
import { PublicError } from '../../../../../packages/contract/src/errors.ts'
import {
  app,
  type BrowserWindow,
  session,
  type Session,
  type WebContents,
  WebContentsView,
} from 'electron'
import {
  BROWSER_TAB_LIMIT,
  externalUrl,
  IpcChannel,
  type BrowserTab,
  type BrowserTabBounds,
  type BrowserTabCommand,
  type BrowserTabOpened,
} from '@adamant/desktop-contract'
import { denyPermissions } from '../harden.mjs'
import {
  browserAddress,
  browserUserAgent,
  ERR_ABORTED,
  loadFailureMessage,
  reportedTitle,
  reportedUrl,
} from './address.mjs'
import { viewRect, type ViewRect } from './bounds.mjs'
import { governTabContents, refuseDevicesAndDownloads } from './policy.mjs'
import {
  newTab,
  tabCleared,
  tabCommitted,
  tabCrashed,
  tabFailed,
  tabMovedInPage,
  tabRequested,
  tabStartedLoading,
  tabStoppedLoading,
  tabTitled,
  type TabHistory,
} from './state.mjs'

/** Tabs keep their own cookies and storage across launches, apart from the app's session. */
const PARTITION = 'persist:adamant-browser'

const SNAPSHOT_JPEG_QUALITY = 88
/** A still of a full 5K window is a few megabytes; this bounds one that is not a still. */
const SNAPSHOT_MAX_BYTES = 12 * 1024 * 1024
/** A view that is not being painted never answers a capture; the pane goes without a still. */
const SNAPSHOT_TIMEOUT_MS = 400
/** Refusals logged per tab. A page can ask a thousand times a second; the log is written once. */
const REFUSALS_LOGGED = 5

interface Tab {
  readonly id: string
  readonly window: BrowserWindow
  readonly view: WebContentsView
  readonly contents: WebContents
  state: BrowserTab
  /** Where the renderer last said the page goes; null while its pane is hidden or covered. */
  wanted: BrowserTabBounds | null
  /** The address to try again after a failed load. */
  retryUrl: string | null
  /** Where the view is drawn right now; null while it is hidden. */
  drawn: ViewRect | null
  closed: boolean
}

/** Every open tab, in the order they were opened. */
const tabs = new Map<string, Tab>()
const watchedWindows = new WeakSet<BrowserWindow>()
const pendingPublish = new Set<BrowserWindow>()
const refusals = new WeakMap<WebContents, number>()
let browserSession: Session | null = null
/** True only while `createTab` is constructing a view, which is when Electron announces it. */
let creatingTabView = false

/** The session every tab runs in, locked down the first time it is asked for. */
function tabSession(): Session {
  if (browserSession !== null) return browserSession
  const created = session.fromPartition(PARTITION)
  // Every permission is refused, which also covers handing a link to another app.
  denyPermissions(created)
  refuseDevicesAndDownloads(created)
  created.setUserAgent(browserUserAgent(created.getUserAgent()))
  browserSession = created
  return created
}

/**
 * Whether `contents` is a browser tab's page. Anything living in the tabs' session is one, and
 * so is whatever Electron announces while a tab's view is being constructed.
 */
export function isBrowserTabContents(contents: WebContents): boolean {
  if (creatingTabView) return true
  return browserSession !== null && contents.session === browserSession
}

function tabsOf(window: BrowserWindow): Tab[] {
  return [...tabs.values()].filter((tab) => tab.window === window)
}

function tabOfContents(contents: WebContents): Tab | null {
  for (const tab of tabs.values()) if (tab.contents === contents) return tab
  return null
}

function send(window: BrowserWindow, channel: IpcChannel, payload: unknown): void {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return
  window.webContents.send(channel, payload)
}

/** One message for however many events a navigation fires in the same turn. */
function publish(window: BrowserWindow): void {
  if (pendingPublish.has(window)) return
  pendingPublish.add(window)
  setImmediate(() => {
    pendingPublish.delete(window)
    send(window, IpcChannel.BrowserTabsChanged, listTabs(window))
  })
}

/**
 * Draws the tab's view where the renderer asked, or hides it. Main alone decides this: a view
 * is on screen only while its pane wants it, there is a page in it, and the rectangle still
 * lies inside the window.
 */
function place(tab: Tab): void {
  if (tab.closed || tab.window.isDestroyed()) return
  const { window, view } = tab
  const [width = 0, height = 0] = window.getContentSize()
  const rect =
    tab.wanted === null || tab.state.view !== 'page'
      ? null
      : viewRect(tab.wanted, { width, height }, window.webContents.getZoomFactor())
  const drawn = tab.drawn
  tab.drawn = rect
  if (rect === null) {
    if (drawn === null) return
    // Keys must not keep going to a page nobody can see.
    if (tab.contents.isFocused()) window.webContents.focus()
    view.setVisible(false)
    return
  }
  if (drawn === null || !sameRect(drawn, rect)) view.setBounds(rect)
  if (drawn === null) view.setVisible(true)
}

function sameRect(a: ViewRect, b: ViewRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** Moves a tab to its next state, then redraws and reports it. */
function update(tab: Tab, next: (state: BrowserTab) => BrowserTab): void {
  if (tab.closed) return
  tab.state = next(tab.state)
  place(tab)
  publish(tab.window)
}

function history(contents: WebContents): TabHistory {
  return {
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
  }
}

function load(tab: Tab, href: string): void {
  tab.retryUrl = null
  update(tab, (state) => tabRequested(state, reportedUrl(href)))
  const { contents } = tab
  contents.loadURL(href).catch(() => {
    // A failed load is reported by `did-fail-provisional-load`. This only keeps a load that
    // never started from spinning for good.
    if (!tab.closed && !contents.isDestroyed() && !contents.isLoading()) {
      update(tab, (state) => ({ ...state, loading: false }))
    }
  })
}

function destroy(tab: Tab): void {
  if (tab.closed) return
  tab.closed = true
  tabs.delete(tab.id)
  const { window, view, contents } = tab
  if (!window.isDestroyed()) {
    if (tab.drawn !== null && !contents.isDestroyed() && contents.isFocused()) {
      window.webContents.focus()
    }
    window.contentView.removeChildView(view)
    publish(window)
  }
  // A child view's contents outlive both the view and its window unless closed by hand.
  if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
}

function watchWindow(window: BrowserWindow): void {
  if (watchedWindows.has(window)) return
  watchedWindows.add(window)
  const conceal = () => {
    for (const tab of tabsOf(window)) {
      tab.wanted = null
      place(tab)
    }
  }
  // A reloaded renderer has forgotten where its panes are. Nothing stays drawn over it until
  // it asks again.
  window.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) conceal()
  })
  window.webContents.on('render-process-gone', conceal)
  window.on('resize', () => {
    for (const tab of tabsOf(window)) place(tab)
  })
  window.once('closed', () => {
    for (const tab of tabsOf(window)) destroy(tab)
  })
}

function createTabView(): WebContentsView {
  const tabsSession = tabSession()
  // `web-contents-created` fires from inside the constructor. The flag names the contents it
  // announces as a tab's, so they get the tab policy (see `governBrowserTab`) before any page.
  creatingTabView = true
  try {
    return new WebContentsView({
      webPreferences: {
        session: tabsSession,
        // No `preload`: a page gets no bridge and nothing of Node.
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        navigateOnDragDrop: false,
        devTools: false,
        // `alert` and `confirm` would put a native box over the whole app, worded by the page.
        disableDialogs: true,
        spellcheck: false,
      },
    })
  } finally {
    creatingTabView = false
  }
}

function createTab(window: BrowserWindow): Tab {
  const view = createTabView()
  const contents = view.webContents
  const id = randomUUID()
  const tab: Tab = {
    id,
    window,
    view,
    contents,
    state: newTab(id),
    wanted: null,
    retryUrl: null,
    drawn: null,
    closed: false,
  }

  contents.on('did-start-loading', () => update(tab, tabStartedLoading))
  contents.on('did-stop-loading', () => {
    const current = reportedUrl(contents.getURL())
    update(tab, (state) => tabStoppedLoading(state, current, history(contents)))
  })
  contents.on('did-navigate', (_event, url) => {
    tab.retryUrl = null
    update(tab, (state) => tabCommitted(state, reportedUrl(url), history(contents)))
  })
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return
    update(tab, (state) => tabMovedInPage(state, reportedUrl(url), history(contents)))
  })
  contents.on('page-title-updated', (_event, title, explicitSet) => {
    // Without a title of its own a page reports its address, which the pane already shows.
    update(tab, (state) => tabTitled(state, explicitSet ? reportedTitle(title) : ''))
  })
  // Not `did-fail-load`: that one also fires for a page that had already arrived and was left
  // while still fetching, which is no failure. This fires once per navigation that ended on
  // Chromium's error page.
  contents.on(
    'did-fail-provisional-load',
    (_event, code, description, validatedUrl, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return
      const href = externalUrl(validatedUrl)
      const message = loadFailureMessage(code, description)
      tab.retryUrl = href
      update(tab, (state) =>
        tabFailed(state, message, href === null ? null : reportedUrl(href), history(contents)),
      )
    },
  )
  contents.on('render-process-gone', () => update(tab, tabCrashed))
  contents.on('destroyed', () => destroy(tab))

  view.setBackgroundColor('#ffffff')
  view.setVisible(false)
  window.contentView.addChildView(view)
  watchWindow(window)
  tabs.set(tab.id, tab)
  publish(window)
  return tab
}

function logRefusal(contents: WebContents, what: string, scheme: string): void {
  const count = (refusals.get(contents) ?? 0) + 1
  refusals.set(contents, count)
  if (count > REFUSALS_LOGGED) return
  const more = count === REFUSALS_LOGGED ? ' Further refusals from this tab are not logged.' : ''
  console.warn(`[browser] refused: ${what} (${scheme}).${more}`)
}

/** A page asked for a link in a new tab. It gets a tab beside it, never a window. */
function openFromPage(opener: WebContents, href: string, foreground: boolean): void {
  // Not inside the handler Electron is still waiting on: the view is made on the next turn.
  setImmediate(() => {
    const source = tabOfContents(opener)
    if (source === null || source.window.isDestroyed()) return
    const { window } = source
    if (tabsOf(window).length >= BROWSER_TAB_LIMIT) {
      logRefusal(opener, 'new tab past the limit', new URL(href).protocol)
      return
    }
    const tab = createTab(window)
    load(tab, href)
    const opened: BrowserTabOpened = { tabId: tab.id, openerId: source.id, foreground }
    // The list first, so the renderer knows the tab it is then told to show.
    send(window, IpcChannel.BrowserTabsChanged, listTabs(window))
    send(window, IpcChannel.BrowserTabOpened, opened)
  })
}

/**
 * Called for every new `webContents`. A browser tab's page takes the tab policy and reports
 * true, so the caller leaves the app window's own guard off it. Anything else reports false.
 */
export function governBrowserTab(contents: WebContents): boolean {
  if (!isBrowserTabContents(contents)) return false
  governTabContents(contents, {
    openTab: (href, foreground) => openFromPage(contents, href, foreground),
    refused: (what, scheme) => logRefusal(contents, what, scheme),
    now: Date.now,
  })
  return true
}

function requireTab(window: BrowserWindow, tabId: string): Tab {
  const tab = tabs.get(tabId)
  if (tab === undefined || tab.window !== window) throw new Error('That browser tab is closed.')
  return tab
}

function requireAddress(address: string): string {
  const href = browserAddress(address)
  if (href === null) {
    throw new PublicError('invalid', 'Enter a web address, such as github.com or localhost:3000.')
  }
  return href
}

export function listTabs(window: BrowserWindow): BrowserTab[] {
  return tabsOf(window).map((tab) => tab.state)
}

export function openTab(window: BrowserWindow, address: string | null): BrowserTab {
  // Checked before the limit, so a mistyped address is the error the person reads.
  const href = address === null ? null : requireAddress(address)
  if (tabsOf(window).length >= BROWSER_TAB_LIMIT) {
    throw new Error(
      `${String(BROWSER_TAB_LIMIT)} browser tabs are open. Close one to open another.`,
    )
  }
  const tab = createTab(window)
  if (href !== null) load(tab, href)
  return tab.state
}

/** Closing a tab that is already gone is not an error: a page can close itself first. */
export function closeTab(window: BrowserWindow, tabId: string): void {
  const tab = tabs.get(tabId)
  if (tab !== undefined && tab.window === window) destroy(tab)
}

export function navigateTab(window: BrowserWindow, tabId: string, address: string): BrowserTab {
  const tab = requireTab(window, tabId)
  load(tab, requireAddress(address))
  return tab.state
}

function reload(tab: Tab): void {
  const { contents, state } = tab
  if (state.view === 'failed' && tab.retryUrl !== null) {
    load(tab, tab.retryUrl)
    return
  }
  if (state.view === 'crashed') {
    // The page's process is gone; loading its address again starts a new one.
    const href = externalUrl(contents.getURL())
    if (href === null) update(tab, tabCleared)
    else load(tab, href)
    return
  }
  if (state.view !== 'blank') contents.reload()
}

export function commandTab(window: BrowserWindow, tabId: string, command: BrowserTabCommand): void {
  const tab = requireTab(window, tabId)
  const { contents } = tab
  switch (command) {
    case 'back':
      if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
      return
    case 'forward':
      if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward()
      return
    case 'reload':
      reload(tab)
      return
    case 'stop':
      contents.stop()
      return
  }
}

/** Where the tab's pane is, or null while it is hidden or covered. Unknown tabs are ignored. */
export function setTabBounds(
  window: BrowserWindow,
  tabId: string,
  bounds: BrowserTabBounds | null,
): void {
  const tab = tabs.get(tabId)
  if (tab === undefined || tab.window !== window) return
  tab.wanted = bounds
  place(tab)
}

/**
 * A still of the page as main draws it, for the pane to show while the view is hidden. The
 * pixels are encoded here, so the renderer never decodes an image a page chose.
 */
export async function captureTab(window: BrowserWindow, tabId: string): Promise<string | null> {
  const tab = tabs.get(tabId)
  if (tab === undefined || tab.window !== window || tab.drawn === null) return null
  let timer: NodeJS.Timeout | undefined
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SNAPSHOT_TIMEOUT_MS)
  })
  try {
    const image = await Promise.race([tab.contents.capturePage(), timedOut])
    if (image === null || image.isEmpty()) return null
    const jpeg = image.toJPEG(SNAPSHOT_JPEG_QUALITY)
    if (jpeg.byteLength > SNAPSHOT_MAX_BYTES) return null
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`
  } catch {
    // The page went away mid-capture.
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Wires the parts of the tab policy that hang off the app itself. Called once, after the app
 * is ready.
 */
export function installBrowserTabs(): void {
  // Electron answers a request for a client certificate with the first one in the store. A
  // page in a tab gets none.
  app.on('select-client-certificate', (event, contents, _url, _certificates, callback) => {
    if (contents === null || !isBrowserTabContents(contents)) return
    event.preventDefault()
    callback()
  })
  // Windows close their own tabs; this covers a quit that leaves one behind.
  app.on('will-quit', () => {
    for (const tab of [...tabs.values()]) destroy(tab)
  })
}
