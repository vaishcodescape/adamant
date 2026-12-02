const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Same default as main: the hosted Adamant API. */
export const DEFAULT_WEB_API_URL = 'https://srv2150203.hstgr.cloud'

/**
 * API origin for the browser build, from `VITE_ADAMANT_API_URL`. Same rules as main's
 * `resolveApiUrl`: https, or http only on loopback; no credentials, path, query or fragment.
 */
export function resolveWebApiUrl(
  raw: string | undefined = import.meta.env.VITE_ADAMANT_API_URL,
): string {
  if (!raw) return DEFAULT_WEB_API_URL

  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('VITE_ADAMANT_API_URL must be a valid absolute URL.')
  }

  const local = LOOPBACK_HOSTS.has(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new Error('VITE_ADAMANT_API_URL must start with https:// (or http:// for localhost).')
  }
  if (parsed.username || parsed.password) {
    throw new Error('VITE_ADAMANT_API_URL must not contain credentials.')
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('VITE_ADAMANT_API_URL must be an origin without a path, query, or fragment.')
  }

  return parsed.origin
}

/** One frame of a Server-Sent Events stream (same shape as main). */
export interface SseFrame {
  id: string
  event: string
  data: string
}

export function parseSse(buffer: string, atEnd = false): { frames: SseFrame[]; rest: string } {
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
