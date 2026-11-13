/**
 * Names the desktop app puts on the repository host so a turn's CLI can call the app's own
 * tools. The token a CLI sees is only `CONTROL_TOKEN_ENV`, set to the read token or the full
 * one for that turn. The other token never reaches the CLI.
 */
export const CONTROL_ENV = {
  url: 'ADAMANT_CONTROL_URL',
  readToken: 'ADAMANT_CONTROL_READ_TOKEN',
  fullToken: 'ADAMANT_CONTROL_TOKEN',
} as const

export const CONTROL_TOKEN_ENV = 'ADAMANT_MCP_TOKEN'
export const CONTROL_SERVER_NAME = 'adamant'

const CONTROL_URL = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/mcp$/

export interface ControlServer {
  readonly name: string
  readonly url: string
  readonly tokenEnv: string
}

/**
 * The tool server for one turn, or null when this process has none. A URL that is not loopback
 * is ignored, so the token is never sent at an address the app itself did not bind.
 */
export function controlServers(
  env: NodeJS.ProcessEnv,
  full: boolean,
): { readonly servers: readonly ControlServer[]; readonly env: Record<string, string> } | null {
  const url = env[CONTROL_ENV.url]
  const token = env[full ? CONTROL_ENV.fullToken : CONTROL_ENV.readToken]
  if (typeof url !== 'string' || typeof token !== 'string' || token.length === 0) return null
  if (!CONTROL_URL.test(url)) return null
  return {
    servers: [{ name: CONTROL_SERVER_NAME, url, tokenEnv: CONTROL_TOKEN_ENV }],
    env: { [CONTROL_TOKEN_ENV]: token },
  }
}
