import { type HealProvider } from '@adamant/contract'
import { type ApiAdapter, type ProviderAdapter } from './adapter.ts'
import { claude } from './adapters/claude.ts'
import { codex } from './adapters/codex.ts'
import { cursor } from './adapters/cursor.ts'
import { openrouter } from './adapters/openrouter.ts'
import {
  cliEnvironmentFor,
  type CliInvocation,
  type CliInvocationInput,
  type CliOutcome,
  type CliReply,
} from './cli.ts'
import { readCliEvents, type CliEvent } from './cli-events.ts'
import { PROVIDER_LABEL, ProviderUnavailableError } from './limits.ts'

/**
 * One adapter per provider. Total over the contract's provider ids, so adding a provider there
 * is a type error here until its adapter is written; nothing else in the harnesses names one.
 */
export const PROVIDER_ADAPTERS: Readonly<Record<HealProvider, ProviderAdapter>> = {
  claude,
  codex,
  cursor,
  openrouter,
}

export function providerAdapter(provider: HealProvider): ProviderAdapter {
  return PROVIDER_ADAPTERS[provider]
}

/** The headless command for one turn on this provider's CLI. */
export function cliInvocation(provider: HealProvider, input: CliInvocationInput): CliInvocation {
  return PROVIDER_ADAPTERS[provider].cli.invocation(input)
}

/**
 * Reads the final message. A non-zero exit with nothing parseable is an error carrying the tail of
 * stderr, which is where every one of these CLIs says it hit a limit or needs a login.
 */
export function readCliReply(
  provider: HealProvider,
  outcome: CliOutcome,
  lastMessage: string | null,
): CliReply {
  return PROVIDER_ADAPTERS[provider].cli.readReply(outcome, lastMessage)
}

/** The environment this provider's CLI runs with: its login, and nothing of the worker's. */
export function cliEnvironment(
  provider: HealProvider,
  env: NodeJS.ProcessEnv = process.env,
  fullAccess = false,
): Record<string, string> {
  return cliEnvironmentFor(PROVIDER_ADAPTERS[provider].cli.loginEnv, env, fullAccess)
}

/** A line reader for one run of this provider's CLI in `cwd`. */
export function createCliEventReader(
  provider: HealProvider,
  cwd: string,
): (line: string) => CliEvent[] {
  return readCliEvents(PROVIDER_ADAPTERS[provider].cli.readEvent, cwd)
}

/** The model API of a provider, or the error that says it runs through its CLI only. */
export function apiAdapter(provider: HealProvider): ApiAdapter {
  const api = PROVIDER_ADAPTERS[provider].api
  if (api === null) {
    throw new ProviderUnavailableError(
      provider,
      `${PROVIDER_LABEL[provider]} has no model API; it runs through its CLI.`,
    )
  }
  return api
}
