import { HealProviderSchema } from '../../../../packages/contract/src/heal-settings.ts'

/**
 * The server's model catalog without the providers this build does not know. A server newer than
 * the app can offer a provider the app has no entry for; showing the rest beats failing the list.
 * Anything that is not a list, or an entry that names no provider, is passed on to be rejected.
 */
export function dropUnknownProviders(body: unknown): unknown {
  if (!Array.isArray(body)) return body
  return body.filter((entry: unknown) => {
    const provider =
      typeof entry === 'object' && entry !== null
        ? (entry as { provider?: unknown }).provider
        : null
    return typeof provider !== 'string' || HealProviderSchema.safeParse(provider).success
  })
}
