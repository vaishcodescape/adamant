import {
  type HealProvider,
  type HealTransport,
  type ProviderUnavailableReason,
} from '@adamant/contract'
import { openAiSource } from './adapters/codex-endpoint.ts'
import { findCli } from './cli.ts'
import { PROVIDER_ADAPTERS } from './registry.ts'

/** How the worker can run a provider here, if it can. `via` and `reason` are safe to show. */
export type ProviderReach =
  | { readonly transport: HealTransport; readonly via: string; readonly binary: string | null }
  | {
      readonly transport: null
      readonly reason: string
      readonly reasonCode?: ProviderUnavailableReason
    }

/**
 * Prefers a model API key, which runs in the worker's own agent loop with its tool boundary and
 * call budget, and falls back to the provider's CLI on whatever login it is signed in with. A CLI
 * found here is assumed signed in; one that is not fails its first repair, which the route treats
 * as an unavailable provider and moves past.
 */
export function providerReach(
  provider: HealProvider,
  env: NodeJS.ProcessEnv = process.env,
  find: (provider: HealProvider, env: NodeJS.ProcessEnv) => string | null = findCli,
): ProviderReach {
  const adapter = PROVIDER_ADAPTERS[provider]
  const api = adapter.api?.via(env) ?? null
  if (api !== null) return { transport: 'api', via: api, binary: null }
  const required = adapter.cli.requiredEnv
  if (required !== undefined && !env[required]) {
    return { transport: null, reason: adapter.cliAccess.missing }
  }
  const binary = find(provider, env)
  if (binary !== null) {
    return { transport: 'cli', via: adapter.cliAccess.via, binary }
  }

  let reasonCode: ProviderUnavailableReason = 'worker_unconfigured'
  if (provider === 'codex') {
    const sourceInfo = openAiSource(env)
    if (sourceInfo.reasonCode) {
      reasonCode = sourceInfo.reasonCode
    }
  }

  return { transport: null, reason: adapter.cliAccess.missing, reasonCode }
}
