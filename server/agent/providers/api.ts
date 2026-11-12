import { PROVIDER_DEFINITIONS, type HealProvider } from '@adamant/contract'
import { PROVIDER_LABEL, ProviderUnavailableError } from './limits.ts'
import { openAiSource, modelEndpoint, type ModelEndpoint } from '../codex-subscription.ts'

/**
 * How a provider's model API is reached here, for the providers that have one. Cursor has none, so
 * it has no entry; its heals run through its CLI. Everything that asks "can the worker call this
 * provider's API, and with what" goes through this table, whether the credential is a key, the
 * Neon gateway or the Codex CLI's own login.
 */
export interface ApiAdapter {
  /** What the API would be reached with, safe to show, or null when it cannot be reached. */
  via(env: NodeJS.ProcessEnv): string | null
  /** The endpoint to call. A caller-supplied key wins; throws, saying what is missing, when none. */
  endpoint(explicit: string | undefined, env: NodeJS.ProcessEnv): ModelEndpoint
}

function keyEnv(provider: HealProvider): string {
  return PROVIDER_DEFINITIONS[provider].apiKeyEnv ?? 'an API key'
}

export const API_ADAPTERS: Readonly<Partial<Record<HealProvider, ApiAdapter>>> = {
  codex: {
    via: (env) => openAiSource(env).source?.via ?? null,
    endpoint: modelEndpoint,
  },
  // The Claude Code login is not an API credential, so Claude heals need a key.
  claude: {
    via: (env) => {
      const name = PROVIDER_DEFINITIONS.claude.apiKeyEnv
      return name !== null && env[name]?.trim() ? name : null
    },
    endpoint: (explicit, env) => {
      if (explicit) return { apiKey: explicit }
      const name = PROVIDER_DEFINITIONS.claude.apiKeyEnv
      const key = name === null ? undefined : env[name]?.trim()
      if (!key) throw new Error(`Claude heals need ${keyEnv('claude')} in the host environment`)
      return { apiKey: key }
    },
  },
}

/** The adapter for a provider, or the error that says it runs through its CLI only. */
export function apiAdapter(provider: HealProvider): ApiAdapter {
  const adapter = API_ADAPTERS[provider]
  if (adapter === undefined) {
    throw new ProviderUnavailableError(
      provider,
      `${PROVIDER_LABEL[provider]} has no model API; it runs through its CLI.`,
    )
  }
  return adapter
}
