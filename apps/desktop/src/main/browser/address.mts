// What a browser tab may be asked to load, and what main says back about it. No Electron here:
// the tests load this file directly, as they do harden.mts.
import { externalUrl } from '@adamant/desktop-contract'

/** Longest address the renderer may send. A longer one is refused, not cut. */
export const BROWSER_ADDRESS_MAX_LENGTH = 2048

/** Longest address and title main reports, so a page cannot grow a message without bound. */
export const BROWSER_URL_REPORT_LENGTH = 8192
export const BROWSER_TITLE_REPORT_LENGTH = 300

/** Chromium's code for a load that something else replaced or stopped; never a failure to show. */
export const ERR_ABORTED = -3

// A scheme, then anything but a digit: `localhost:3000` and `example.com:8080` name a port.
const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i
const IPV4_HOST = /^\d{1,3}(?:\.\d{1,3}){3}$/
// Spaces, control characters, and the invisible and direction-changing characters that make one
// address read as another.
const UNSAFE_IN_ADDRESS = /[\s\p{Cc}\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u
const DIRECTION_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * Hosts that have no certificate to offer are tried over plain http: this machine, an IP
 * literal, or a single-label name on the local network. Everything else is tried over https.
 */
function prefersHttp(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.startsWith('[') ||
    IPV4_HOST.test(hostname) ||
    !hostname.includes('.')
  )
}

/**
 * Turns what was typed in the address field into the URL a tab loads: `localhost:3000` becomes
 * `http://localhost:3000/` and `github.com/x` becomes `https://github.com/x`. Returns null for
 * anything that is not an http or https address, so `file:`, `javascript:`, `data:`, `about:`
 * and every scheme some other app registered never reach a tab.
 */
export function browserAddress(input: string): string | null {
  const typed = input.trim()
  if (typed.length === 0 || typed.length > BROWSER_ADDRESS_MAX_LENGTH) return null
  if (UNSAFE_IN_ADDRESS.test(typed)) return null
  if (EXPLICIT_SCHEME.test(typed)) return externalUrl(typed)

  let probe: URL
  try {
    probe = new URL(`https://${typed}`)
  } catch {
    return null
  }
  // `me@example.com` parses as a host with a user name. It is an email address, not a page.
  if (probe.username !== '' || probe.password !== '') return null

  // Judged on what was typed, not on what the parser made of it: a bare number parses as an
  // IPv4 address, and a default port is dropped from the parsed URL.
  const authority = typed.split(/[/?#\\]/, 1)[0] ?? ''
  const typedHost = authority.replace(/:\d+$/, '').toLowerCase()
  const hasPort = typedHost.length < authority.length
  const looksLikeHost = typedHost.includes('.') || typedHost.startsWith('[')
  // One bare word is not an address. With a port it is a machine on the local network.
  if (!looksLikeHost && !hasPort && typedHost !== 'localhost') return null

  return externalUrl(`${prefersHttp(probe.hostname) ? 'http' : 'https'}://${typed}`)
}

/** A page's address as main reports it: http or https, and bounded. Anything else reads empty. */
export function reportedUrl(url: string): string {
  const href = externalUrl(url)
  if (href === null) return ''
  return href.length > BROWSER_URL_REPORT_LENGTH ? href.slice(0, BROWSER_URL_REPORT_LENGTH) : href
}

/** A page's title as main reports it: one bounded line with nothing that reorders the text. */
export function reportedTitle(title: string): string {
  const oneLine = title
    .replace(/\p{Cc}+/gu, ' ')
    .replace(DIRECTION_MARKS, '')
    .replace(/\s+/g, ' ')
    .trim()
  return oneLine.length > BROWSER_TITLE_REPORT_LENGTH
    ? oneLine.slice(0, BROWSER_TITLE_REPORT_LENGTH)
    : oneLine
}

/**
 * The user agent tabs send: Chromium's own, without the tokens that name this app and Electron.
 * A page has no business learning which app it was opened in, or at what version.
 */
export function browserUserAgent(defaultUserAgent: string): string {
  return defaultUserAgent.replace(
    / (?!Mozilla\/|AppleWebKit\/|Chrome\/|Safari\/)[^\s()/]+\/[^\s()]+/g,
    '',
  )
}

const LOAD_FAILURES: ReadonlyMap<string, string> = new Map([
  ['ERR_NAME_NOT_RESOLVED', 'The address could not be found. Check the spelling.'],
  ['ERR_INTERNET_DISCONNECTED', 'This computer is offline.'],
  ['ERR_CONNECTION_REFUSED', 'Nothing is listening at this address. Is the server running?'],
  ['ERR_CONNECTION_RESET', 'The connection was reset before the page arrived.'],
  ['ERR_CONNECTION_CLOSED', 'The server closed the connection before the page arrived.'],
  ['ERR_CONNECTION_TIMED_OUT', 'The server took too long to answer.'],
  ['ERR_TIMED_OUT', 'The server took too long to answer.'],
  ['ERR_ADDRESS_UNREACHABLE', 'The address cannot be reached from this network.'],
  ['ERR_NETWORK_CHANGED', 'The network changed while the page was loading.'],
  ['ERR_TOO_MANY_REDIRECTS', 'The page redirected too many times.'],
  ['ERR_EMPTY_RESPONSE', 'The server sent nothing back.'],
  ['ERR_SSL_PROTOCOL_ERROR', 'A secure connection could not be made.'],
  ['ERR_UNSAFE_REDIRECT', 'The page redirected somewhere Adamant does not open.'],
])

/**
 * One sentence for a failed load. `description` is Chromium's own name for the error
 * (`ERR_CONNECTION_REFUSED`), never text from the page; it stays in the sentence so the exact
 * failure can be looked up, and anything that is not such a name is replaced by the code.
 */
export function loadFailureMessage(code: number, description: string): string {
  const name = /^[A-Z][A-Z0-9_]{2,63}$/.test(description) ? description : `error ${String(code)}`
  if (name.startsWith('ERR_CERT_')) {
    return `The site's certificate is not trusted, so the page was not loaded (${name}).`
  }
  const known = LOAD_FAILURES.get(name)
  return known === undefined ? `The page could not be loaded (${name}).` : `${known} (${name})`
}
