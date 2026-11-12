import { type HealProvider, type HealTransport } from '@adamant/contract'
import { neonGatewayOptions } from '../../neon/gateway.ts'
import { readCodexSubscription } from '../codex-subscription.ts'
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
export function providerReach(
  provider: HealProvider,
  env: NodeJS.ProcessEnv = process.env,
  find: (provider: HealProvider, env: NodeJS.ProcessEnv) => string | null = findCli,
): ProviderReach {
  const cli = (via: string, reason: string): ProviderReach => {
    const binary = find(provider, env)
    return binary === null ? { transport: null, reason } : { transport: 'cli', via, binary }
  }
  switch (provider) {
    case 'codex': {
      let subscription = false
      try {
        subscription = readCodexSubscription(env) !== undefined
      } catch {
        // An expired or API-key Codex login: the CLI can still run on it.
      }
      if (subscription) return { transport: 'api', via: 'Codex login', binary: null }
      if (neonGatewayOptions(env)) return { transport: 'api', via: 'Neon AI gateway', binary: null }
      if (env.OPENAI_API_KEY?.trim())
        return { transport: 'api', via: 'OPENAI_API_KEY', binary: null }
      return cli(
        'Codex CLI',
        'Sign in with the Codex CLI, or set OPENAI_API_KEY, to heal with Codex.',
      )
    }
    case 'claude':
      if (env.ANTHROPIC_API_KEY?.trim()) {
        return { transport: 'api', via: 'ANTHROPIC_API_KEY', binary: null }
      }
      return cli(
        'Claude Code login',
        'Install Claude Code and sign in, or set ANTHROPIC_API_KEY, to heal with Claude.',
      )
    case 'cursor':
      return cli(
        'Cursor CLI login',
        'Install the Cursor CLI (cursor-agent) and sign in to heal with Cursor.',
      )
  }
}
