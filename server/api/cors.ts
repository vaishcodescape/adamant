import { type MiddlewareHandler } from 'hono'

const DEFAULT_WEB_ORIGINS = ['https://adamant-alpha.vercel.app']

/**
 * Origins allowed to call the API from a browser (the Vercel web UI). Electron never needs
 * CORS: its main process is not a browser. Extra origins come from `ADAMANT_WEB_ORIGINS`
 * (comma-separated).
 */
export function webCorsOrigins(env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  const extra = (env.ADAMANT_WEB_ORIGINS ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  return new Set([...DEFAULT_WEB_ORIGINS, ...extra])
}

/**
 * Credential-less CORS for allowlisted web origins. Session tokens travel as Bearer headers,
 * not cookies, so `Access-Control-Allow-Credentials` stays off.
 */
export function createWebCorsMiddleware(
  origins: ReadonlySet<string> = webCorsOrigins(),
): MiddlewareHandler {
  return async (c, next) => {
    const origin = c.req.header('Origin')
    if (origin && origins.has(origin)) {
      c.header('Access-Control-Allow-Origin', origin)
      c.header('Vary', 'Origin')
      c.header(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Accept, If-Match, Last-Event-ID',
      )
      c.header('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
      c.header('Access-Control-Max-Age', '86400')
    }
    if (c.req.method === 'OPTIONS') {
      return c.body(null, 204)
    }
    await next()
  }
}
