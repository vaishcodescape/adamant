/**
 * The coding agents Adamant can run, defined once. Everything that needs to know a provider's
 * name, binary or credentials reads it from here, so adding a provider starts with one entry and
 * the places that list providers (pickers, routing, detection, limits) follow.
 */

export interface ProviderDefinition {
  readonly id: ProviderId
  /** The product, as its maker writes it: "Claude Code". */
  readonly label: string
  /** One word for tight places, such as a status-bar segment or an error sentence: "Claude". */
  readonly shortLabel: string
  /** The command a user types. Empty for an API-only provider. */
  readonly binary: string
  /** The environment variable of a model API key the worker's own agent loop can use. Null: CLI only. */
  readonly apiKeyEnv: string | null
  /** Where the provider ranks when a heal has none chosen: lowest first. */
  readonly healPriority: number
}

export const PROVIDER_IDS = ['claude', 'codex', 'cursor', 'openrouter'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

export const PROVIDER_DEFINITIONS: Readonly<Record<ProviderId, ProviderDefinition>> = {
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    binary: '',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    healPriority: 3,
  },
  claude: {
    id: 'claude',
    label: 'Claude Code',
    shortLabel: 'Claude',
    binary: 'claude',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    healPriority: 1,
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    shortLabel: 'Codex',
    binary: 'codex',
    apiKeyEnv: 'OPENAI_API_KEY',
    healPriority: 0,
  },
  cursor: {
    id: 'cursor',
    label: 'Cursor',
    shortLabel: 'Cursor',
    binary: 'cursor-agent',
    apiKeyEnv: null,
    healPriority: 2,
  },
}

export function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value)
}

/** One value per provider, picked from its definition. For tables that used to be written out by hand. */
export function providerRecord<Value>(
  pick: (definition: ProviderDefinition) => Value,
): Readonly<Record<ProviderId, Value>> {
  return Object.fromEntries(
    PROVIDER_IDS.map((id) => [id, pick(PROVIDER_DEFINITIONS[id])]),
  ) as Record<ProviderId, Value>
}

/**
 * The providers a heal may run on, in the order it tries them. The tuple type is what `z.enum`
 * wants; the order comes from each definition's `healPriority`.
 */
export const HEAL_PROVIDERS = [...PROVIDER_IDS].sort(
  (a, b) => PROVIDER_DEFINITIONS[a].healPriority - PROVIDER_DEFINITIONS[b].healPriority,
) as unknown as readonly [ProviderId, ...ProviderId[]]

export const PROVIDER_BINARIES = providerRecord((definition) => definition.binary)
export const PROVIDER_SHORT_LABELS = providerRecord((definition) => definition.shortLabel)
