import { HEAL_PROVIDERS, type HealProvider, type HealProviderCatalog } from '@adamant/contract'
import { runCli, type CliRunner } from './providers/cli.ts'
import { type ProviderLimitStore } from './providers/limits.ts'
import { providerReach } from './providers/reach.ts'
import { PROVIDER_ADAPTERS } from './providers/registry.ts'

/**
 * Every provider a heal can run on, with its models, how this machine would run it and why it
 * cannot when it cannot. Reads only public model metadata; credentials and CLI configuration
 * never leave the host. `limitedUntil` is a usage limit a worker hit and is waiting out.
 */
export async function readHealCatalog(
  env = process.env,
  options: {
    limits?: ProviderLimitStore
    now?: Date
    runner?: CliRunner
    find?: (provider: HealProvider, env: NodeJS.ProcessEnv) => string | null
  } = {},
): Promise<HealProviderCatalog[]> {
  // Advisory here: a limit that cannot be read must not hide the providers themselves.
  const limited: Map<HealProvider, Date> = options.limits
    ? await options.limits.active(options.now ?? new Date()).catch(() => new Map())
    : new Map()
  return Promise.all(
    HEAL_PROVIDERS.map(async (provider): Promise<HealProviderCatalog> => {
      const reach = providerReach(provider, env, options.find)
      const models = await PROVIDER_ADAPTERS[provider].models({
        env,
        // Only a CLI the heal would actually run is asked for its list.
        binary: reach.transport === 'cli' ? reach.binary : null,
        runner: options.runner ?? runCli,
      })
      const until = limited.get(provider)
      const isLimited = until !== undefined
      return {
        provider,
        available: reach.transport !== null,
        ...(reach.transport === null
          ? {
              reason: reach.reason,
              ...(isLimited
                ? { reasonCode: 'rate_limited' as const }
                : reach.reasonCode
                  ? { reasonCode: reach.reasonCode }
                  : {}),
            }
          : { transport: reach.transport, via: reach.via }),
        ...(isLimited ? { limitedUntil: until.toISOString() } : {}),
        models,
      }
    }),
  )
}
