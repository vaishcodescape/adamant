import { PROVIDER_DEFINITIONS, type HealProvider, type HealTransport } from '@adamant/contract'
import { API_ADAPTERS } from './api.ts'
import { findCli } from './cli.ts'

/** How the worker can run a provider here, if it can. `via` and `reason` are safe to show. */
export type ProviderReach =
  | { readonly transport: HealTransport; readonly via: string; readonly binary: string | null }
  | { readonly transport: null; readonly reason: string }

/**
 * Prefers a model API key, which runs in the worker's own agent loop with its tool boundary and
 * call budget, and falls back to the provider's CLI on whatever login it is signed in with. A CLI
 * found here is assumed signed in; one that is not fails its first repair, which the route treats
 * as an unavailable provider and moves past.
 */
/** What reaching a provider through its CLI is called, and what to do when the CLI is not there. */
const CLI_ACCESS: Readonly<Record<HealProvider, { via: string; missing: string }>> = {
  codex: {
    via: 'Codex CLI',
    missing: `Sign in with the Codex CLI, or set ${PROVIDER_DEFINITIONS.codex.apiKeyEnv ?? 'an API key'}, to heal with Codex.`,
  },
  claude: {
    via: 'Claude Code login',
    missing: `Install Claude Code and sign in, or set ${PROVIDER_DEFINITIONS.claude.apiKeyEnv ?? 'an API key'}, to heal with Claude.`,
  },
  cursor: {
    via: 'Cursor CLI login',
    missing: `Install the Cursor CLI (${PROVIDER_DEFINITIONS.cursor.binary}) and sign in to heal with Cursor.`,
  },
}

export function providerReach(
  provider: HealProvider,
  env: NodeJS.ProcessEnv = process.env,
  find: (provider: HealProvider, env: NodeJS.ProcessEnv) => string | null = findCli,
): ProviderReach {
  const api = API_ADAPTERS[provider]?.via(env) ?? null
  if (api !== null) return { transport: 'api', via: api, binary: null }
  const binary = find(provider, env)
  const access = CLI_ACCESS[provider]
  return binary === null
    ? { transport: null, reason: access.missing }
    : { transport: 'cli', via: access.via, binary }
}
