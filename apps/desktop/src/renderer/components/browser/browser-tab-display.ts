import { type BrowserTab } from '@adamant/desktop-contract'

/** A page's host with its port and without a leading `www.`: `github.com`, `localhost:3000`. */
export function browserTabHost(url: string): string | null {
  try {
    const { host } = new URL(url)
    return host.length > 0 ? host.replace(/^www\./, '') : null
  } catch {
    return null
  }
}

/** What a tab is called in a list: the page's own title, else its host, else "New tab". */
export function browserTabTitle(tab: Pick<BrowserTab, 'title' | 'url'>): string {
  const title = tab.title.trim()
  if (title.length > 0) return title
  return browserTabHost(tab.url) ?? 'New tab'
}

/** The host shown beside a titled tab. Null when the row already reads as the host, or has none. */
export function browserTabSecondary(tab: Pick<BrowserTab, 'title' | 'url'>): string | null {
  const host = browserTabHost(tab.url)
  if (host === null) return null
  const title = tab.title.trim()
  return title.length > 0 && title !== host ? host : null
}

/** A tab's state in words, for a row's accessible name. Empty when there is nothing to add. */
export function browserTabStateLabel(tab: Pick<BrowserTab, 'view' | 'loading'>): string {
  if (tab.view === 'crashed') return 'stopped working'
  if (tab.view === 'failed') return 'did not load'
  return tab.loading ? 'loading' : ''
}
