const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** The hosted Adamant API, which `pnpm dev` uses too unless `ADAMANT_API_URL` names another. */
export const DEFAULT_API_URL = 'https://srv2150203.hstgr.cloud'

/**
 * The API origin main talks to, from `ADAMANT_API_URL`: https, or http only on this
 * machine; no credentials, path, query or fragment. A session token is sent to
 * this origin, so anything looser could hand it to someone else.
 */
export function resolveApiUrl(raw: string | undefined): string {
  if (!raw) return DEFAULT_API_URL

  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('ADAMANT_API_URL must be a valid absolute URL.')
  }

  const local = LOOPBACK_HOSTS.has(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new Error('ADAMANT_API_URL must start with https:// (or http:// for localhost).')
  }
  if (parsed.username || parsed.password) {
    throw new Error('ADAMANT_API_URL must not contain credentials.')
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('ADAMANT_API_URL must be an origin without a path, query, or fragment.')
  }

  return parsed.origin
}

/** One frame of a Server-Sent Events stream. */
export interface SseFrame {
  id: string
  event: string
  data: string
}

/**
 * Splits buffered SSE text into complete frames and the unfinished remainder.
 * Comment lines (heartbeats) and frames without data are dropped.
 */
export function parseSse(buffer: string, atEnd = false): { frames: SseFrame[]; rest: string } {
  // The following chunk may start with the LF of a CRLF pair.
  const pendingCR = !atEnd && buffer.endsWith('\r')
  const normalized = (pendingCR ? buffer.slice(0, -1) : buffer).replace(/\r\n?/g, '\n')
  const blocks = normalized.split('\n\n')
  const rest = (blocks.pop() ?? '') + (pendingCR ? '\r' : '')
  const frames: SseFrame[] = []

  for (const block of blocks) {
    let id = ''
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'id') id = value
      else if (field === 'event') event = value
      else if (field === 'data') data.push(value)
    }
    if (data.length > 0) frames.push({ id, event, data: data.join('\n') })
  }

  return { frames, rest }
}
