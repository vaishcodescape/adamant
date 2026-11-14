// What a browser tab reports as its page comes and goes. No Electron here: tabs.ts turns
// Electron's events into these steps, and the tests walk the same steps directly.
import type { BrowserTab } from '@adamant/desktop-contract'

export type TabHistory = Pick<BrowserTab, 'canGoBack' | 'canGoForward'>

export function newTab(id: string): BrowserTab {
  return {
    id,
    url: '',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    view: 'blank',
    error: null,
  }
}

/** Main was asked to load `url`. The address shows at once, as in any browser; the page follows. */
export function tabRequested(tab: BrowserTab, url: string): BrowserTab {
  return { ...tab, url, loading: true, error: null }
}

export function tabStartedLoading(tab: BrowserTab): BrowserTab {
  return { ...tab, loading: true }
}

/**
 * Loading ended. A load that was stopped leaves the address of a page that never arrived, so a
 * tab that has a page goes back to that page's own address.
 */
export function tabStoppedLoading(
  tab: BrowserTab,
  currentUrl: string,
  history: TabHistory,
): BrowserTab {
  return {
    ...tab,
    ...history,
    loading: false,
    url: tab.view === 'page' ? currentUrl : tab.url,
  }
}

/** A document arrived. Its title is not known yet; an empty `url` means it is not a web page. */
export function tabCommitted(tab: BrowserTab, url: string, history: TabHistory): BrowserTab {
  return { ...tab, ...history, url, title: '', view: url === '' ? 'blank' : 'page', error: null }
}

/** The page changed its address without loading a new document. */
export function tabMovedInPage(tab: BrowserTab, url: string, history: TabHistory): BrowserTab {
  return { ...tab, ...history, url }
}

export function tabTitled(tab: BrowserTab, title: string): BrowserTab {
  return { ...tab, title }
}

/**
 * A load ended on an error. `url` is the address that failed, when it is one a tab may load:
 * it stays in the address field so the load can be tried again.
 */
export function tabFailed(
  tab: BrowserTab,
  message: string,
  url: string | null,
  history: TabHistory,
): BrowserTab {
  return { ...tab, ...history, url: url ?? tab.url, title: '', view: 'failed', error: message }
}

/** The page's process ended. The address stays, so reloading can start it again. */
export function tabCrashed(tab: BrowserTab): BrowserTab {
  return { ...tab, title: '', loading: false, view: 'crashed', error: null }
}

/** Back to a new tab: nothing loaded, nothing to reload. */
export function tabCleared(tab: BrowserTab): BrowserTab {
  return { ...newTab(tab.id), canGoBack: tab.canGoBack, canGoForward: tab.canGoForward }
}
