/**
 * What an error may say to the person using Adamant. A message reaches them only when it was
 * written for them (`PublicError`) or after `scrubEndpoints` has taken out everything that names
 * our infrastructure: server addresses, ports, API routes, connection strings and, from the
 * server, the machine's own paths. The full error always goes to the log instead.
 */

export const PUBLIC_ERROR_MESSAGES = {
  internal: 'Something went wrong on our side. Try again in a moment.',
  invalid: 'That is not valid. Check it and try again.',
  unreachable: "Adamant can't reach its server right now. Check your connection and try again.",
  misconfigured: "Adamant's server address is not set up correctly. Reinstall or update Adamant.",
  bad_response:
    "Adamant's server sent a reply this version can't read. Update Adamant and try again.",
  timeout: 'The request took too long. Try again.',
  unauthorized: 'Your session ended. Sign in again.',
  forbidden: "You don't have access to that.",
  not_found: 'That could not be found. It may have been removed.',
  conflict: 'That changed while you were working on it. Refresh and try again.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
  unavailable: "Adamant's server is busy or down for a moment. Try again shortly.",
} as const

export type PublicErrorCode = keyof typeof PUBLIC_ERROR_MESSAGES

/** An error whose message was written for the person using Adamant, so it is shown as it is. */
export class PublicError extends Error {
  readonly code: PublicErrorCode
  readonly status: number | null
  constructor(
    code: PublicErrorCode,
    message?: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(
      message ?? PUBLIC_ERROR_MESSAGES[code],
      options.cause === undefined ? undefined : { cause: options.cause },
    )
    this.name = 'PublicError'
    this.code = code
    this.status = options.status ?? null
  }
}

/** The kind of failure an HTTP status means, for a reply that carried no message of its own. */
export function codeForStatus(status: number): PublicErrorCode {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 409 || status === 412) return 'conflict'
  if (status === 429) return 'rate_limited'
  if (status === 502 || status === 503) return 'unavailable'
  return 'internal'
}

const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>`)\]]+/gi
const METHOD_PATH = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[^\s'"<>`]*/g
// Named hosts with a port arrive inside URLs; a bare `name.ext:12` is a file and line.
const HOST_PORT = /(?:\blocalhost|\b\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\]):\d{2,5}\b/gi
// Node's network errors name the host after the code: `getaddrinfo ENOTFOUND api.example.com`.
const NETWORK_ERROR_HOST =
  /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH)\s+[^\s,;]+/g
const IP_ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g
// A path of at least two segments from the root, or a home or Windows drive path.
const ABSOLUTE_PATH = /(?:^|(?<=[\s'"(=:]))(?:~|[A-Z]:)?[/\\](?:[\w.@-]+[/\\])+[\w.@-]*/g
const SERVICE = 'a service'

/**
 * Takes the endpoints out of text bound for a person. `paths` also takes out absolute paths,
 * which on the server name the worker's own disk; the desktop leaves them, since there they
 * name the person's own folders. Returns the text unchanged when there is nothing to take out.
 */
export function scrubEndpoints(text: string, options: { paths?: boolean } = {}): string {
  let scrubbed = text
    // A sentence's closing stop is not part of the address.
    .replace(URL_PATTERN, (url) => SERVICE + (/[.,;:!?]+$/.exec(url)?.[0] ?? ''))
    .replace(METHOD_PATH, 'a request')
    .replace(NETWORK_ERROR_HOST, `$1 ${SERVICE}`)
    .replace(HOST_PORT, SERVICE)
    .replace(IP_ADDRESS, SERVICE)
  if (options.paths === true) scrubbed = scrubbed.replace(ABSOLUTE_PATH, 'a path')
  // "Troubleshooting URL: a service" and the like say nothing once the address is gone.
  return scrubbed
    .replace(
      /\s*(?:troubleshooting|see|docs?|more info(?:rmation)?)(?:\s+url)?:?\s+a service\.?/gi,
      '',
    )
    .replace(/\b(a service)(?:[\s,/]+a service)+/g, '$1')
    .trim()
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : ''
}

/**
 * The text to show for any error: a `PublicError`'s own message, else the error's message with
 * its endpoints taken out, else `fallback`. Stacks and causes never go along.
 */
export function publicMessage(
  error: unknown,
  fallback: string = PUBLIC_ERROR_MESSAGES.internal,
  options: { paths?: boolean } = {},
): string {
  if (error instanceof PublicError) return error.message
  const scrubbed = scrubEndpoints(messageOf(error), options)
  return scrubbed.length > 0 ? scrubbed.slice(0, 1000) : fallback
}
