import { publicMessage, scrubEndpoints } from '@adamant/contract'

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EHOSTUNREACH',
])

export const COULD_NOT_REPRODUCE_REASON =
  'The failure could not be reproduced on unchanged code. It may have been flaky, caused by an external service, or specific to the CI runner.'

export const UNFIXABLE_FAILURE_PREFIX =
  'The failed check cannot be re-run in the sandbox to verify a fix.'

export function unfixableFailureReason(firstBlockedLine?: string): string {
  return firstBlockedLine
    ? `${UNFIXABLE_FAILURE_PREFIX} ${firstBlockedLine}`
    : UNFIXABLE_FAILURE_PREFIX
}

export const BASE_INSTALL_FAILED_PREFIX =
  "The repository's dependencies could not be installed in the sandbox on the unchanged code, so no fix could be tested."

/** Says what the install said, in its last line, which is where an installer puts its error. */
export function baseInstallFailedReason(installOutput: string): string {
  const last = installOutput
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1)
  return last
    ? `${BASE_INSTALL_FAILED_PREFIX} The install ended with: ${last.slice(0, 300)}`
    : BASE_INSTALL_FAILED_PREFIX
}

/** Thrown at the next publishing step of a run that was stopped from the app. */
export class RunStoppedError extends Error {
  constructor() {
    super('The heal was stopped')
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined
}

/** What GitHub refusing a request means for the heal, by status; never the route it called. */
function githubReason(status: number): string {
  if (status === 401 || status === 403)
    return 'GitHub refused access. Check that the Adamant GitHub App can still reach this repository.'
  if (status === 404)
    return 'GitHub could not find something this heal needed: the repository, its checks or the pull request.'
  if (status === 409 || status === 422)
    return 'GitHub refused the change. The branch may have moved, or the pull request may conflict.'
  if (status === 429) return "GitHub's rate limit was reached. The heal will try again."
  if (status >= 500) return 'GitHub had a problem answering. The heal will try again.'
  return 'GitHub rejected a request this heal made.'
}

/**
 * The reason a heal shows for an error, written for the person reading its timeline. GitHub,
 * database and network failures are described by what they mean for the heal; anything else
 * keeps its words with the endpoints and the worker's own paths taken out. The error itself
 * still belongs in the worker log.
 */
export function publicRunReason(error: unknown): string {
  const status = field(error, 'status')
  if (field(error, 'name') === 'GitHubApiError' && typeof status === 'number')
    return githubReason(status)
  const code = field(error, 'code') ?? field(field(error, 'cause'), 'code')
  // Postgres reports a five-character SQLSTATE and a severity; neither is for a person.
  if (
    typeof code === 'string' &&
    /^[0-9A-Z]{5}$/.test(code) &&
    field(error, 'severity') !== undefined
  )
    return "Adamant's database was unavailable. The heal will try again."
  if (typeof code === 'string' && NETWORK_CODES.has(code))
    return 'A service this heal needs could not be reached. The heal will try again.'
  if (error instanceof TypeError && error.message === 'fetch failed')
    return 'A service this heal needs could not be reached. The heal will try again.'
  return publicMessage(error, 'The heal stopped on an internal error.', { paths: true })
}

/**
 * True when an error reflects a transient infrastructure, network, timeout,
 * rate-limit, or GitHub 5xx failure safe for queue retry rather than permanent failure.
 */
export function isTransientInfrastructureError(error: unknown): boolean {
  const name = field(error, 'name')
  const status = field(error, 'status')
  if (name === 'GitHubApiError' && typeof status === 'number') {
    return status === 429 || status >= 500
  }
  if (name === 'TimeoutError') return true
  const code = field(error, 'code') ?? field(field(error, 'cause'), 'code')
  if (typeof code === 'string' && NETWORK_CODES.has(code)) return true
  if (
    typeof code === 'string' &&
    /^[0-9A-Z]{5}$/.test(code) &&
    field(error, 'severity') !== undefined
  ) {
    return true
  }
  if (error instanceof TypeError && error.message === 'fetch failed') return true
  return false
}

/**
 * The reason for an error that ends the run where it is, with nothing queued to try again. Only
 * the worker's own catch hands an error back to the queue; a publish or merge step that records
 * its failure does not, so it must not promise a retry.
 */
export function finalRunReason(error: unknown): string {
  return publicRunReason(error).replace(
    / The heal will try again\.$/,
    ' Start the heal again to retry.',
  )
}

/** Text a heal records that came from a tool (git, the sandbox), with the worker's paths out. */
export function publicToolText(text: string): string {
  return scrubEndpoints(text, { paths: true })
}
