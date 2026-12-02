/**
 * Client for the desktop app's loopback control plane (Phase 2). The host listens on
 * 127.0.0.1 only and requires a Bearer pairing token discovered via /pair after the user
 * allows the browser in the desktop app.
 */

const PORTS = [47821, 47822, 47823, 47824, 47825] as const
const PAIR_KEY = 'adamant:local-host-pair'

export class LocalHostUnavailableError extends Error {
  constructor() {
    super('Adamant is not running on this computer.')
    this.name = 'LocalHostUnavailableError'
  }
}

export function localHostUnavailable(error: unknown): boolean {
  return error instanceof LocalHostUnavailableError
}

interface PairResponse {
  readonly token: string
  readonly port: number
}

export interface LocalHostClient {
  invoke(method: string, ...args: unknown[]): Promise<unknown>
}

function savedPair(): PairResponse | null {
  try {
    const raw = sessionStorage.getItem(PAIR_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { token?: unknown; port?: unknown }
    if (typeof parsed.token !== 'string' || typeof parsed.port !== 'number') return null
    return { token: parsed.token, port: parsed.port }
  } catch {
    return null
  }
}

function rememberPair(pair: PairResponse): void {
  try {
    sessionStorage.setItem(PAIR_KEY, JSON.stringify(pair))
  } catch {
    // optional
  }
}

async function tryPair(port: number): Promise<PairResponse | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(800),
    })
    if (!response.ok) return null
    const body: unknown = await response.json().catch(() => null)
    if (
      typeof body !== 'object' ||
      body === null ||
      typeof (body as { token?: unknown }).token !== 'string'
    ) {
      return null
    }
    return { token: (body as { token: string }).token, port }
  } catch {
    return null
  }
}

async function tryHealth(pair: PairResponse): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${pair.port}/health`, {
      headers: { Authorization: `Bearer ${pair.token}` },
      signal: AbortSignal.timeout(800),
    })
    return response.ok
  } catch {
    return false
  }
}

/** Finds a paired desktop host on loopback, or throws LocalHostUnavailableError. */
export async function connectLocalHost(): Promise<LocalHostClient> {
  const existing = savedPair()
  if (existing && (await tryHealth(existing))) {
    return createClient(existing)
  }

  for (const port of PORTS) {
    const pair = await tryPair(port)
    if (pair === null) continue
    if (!(await tryHealth(pair))) continue
    rememberPair(pair)
    return createClient(pair)
  }

  throw new LocalHostUnavailableError()
}

function createClient(pair: PairResponse): LocalHostClient {
  return {
    async invoke(method: string, ...args: unknown[]): Promise<unknown> {
      const response = await fetch(`http://127.0.0.1:${pair.port}/rpc`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pair.token}`,
        },
        body: JSON.stringify({ method, args }),
        signal: AbortSignal.timeout(60_000),
      })
      const body: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const message =
          typeof body === 'object' &&
          body !== null &&
          typeof (body as { error?: unknown }).error === 'string'
            ? (body as { error: string }).error
            : `Local host failed (${response.status}).`
        throw new Error(message)
      }
      if (
        typeof body === 'object' &&
        body !== null &&
        'result' in (body as Record<string, unknown>)
      ) {
        return (body as { result: unknown }).result
      }
      return body
    },
  }
}
