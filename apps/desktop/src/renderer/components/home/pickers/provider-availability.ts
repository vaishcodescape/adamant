import { type DetectedProvider, type ProviderId } from '@adamant/desktop-contract'

/**
 * What main said about a provider's CLI. `unknown` is its own answer: outside the desktop app,
 * or when detection failed, nothing was looked for, and a provider must not be drawn as missing
 * on the strength of that.
 */
export type ProviderAvailability = 'installed' | 'missing' | 'checking' | 'unknown'

export type ProviderAvailabilityMap = Readonly<Record<ProviderId, ProviderAvailability>>

export function providerAvailability(
  detected: ReadonlyArray<DetectedProvider> | undefined,
  checking: boolean,
): ProviderAvailabilityMap {
  const answer = (id: ProviderId): ProviderAvailability => {
    if (detected === undefined) return checking ? 'checking' : 'unknown'
    const entry = detected.find((provider) => provider.id === id)
    if (entry === undefined) return 'unknown'
    return entry.installed ? 'installed' : 'missing'
  }
  return {
    claude: answer('claude'),
    codex: answer('codex'),
    cursor: answer('cursor'),
    openrouter: answer('openrouter'),
  }
}
