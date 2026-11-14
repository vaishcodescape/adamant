import { externalUrl } from '@adamant/desktop-contract'

/**
 * Opens a link printed in a terminal. A program can print any text as a link, so only a web
 * address passes, and it leaves the same way every link in the app does: a new-window anchor,
 * which main checks again and hands to the browser.
 */
export function openTerminalLink(uri: string): void {
  const href = externalUrl(uri)
  if (href === null) return
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.target = '_blank'
  anchor.rel = 'noreferrer'
  anchor.click()
}
