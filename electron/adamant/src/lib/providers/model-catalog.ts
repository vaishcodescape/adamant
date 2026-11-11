import { PROVIDER_IDS, type ProviderId } from '@adamant/shared'
import { PROVIDER_META } from '@/lib/providers/provider-meta'

/**
 * What the Agent prompt can ask a coding-agent CLI for. Deliberately small: Adamant does not
 * read the CLIs' model lists yet, so it offers only what holds on every install. `Default`
 * leaves the choice to the CLI's own configuration, and Claude Code adds the three aliases the
 * CLI itself resolves. No versioned model ids are listed, because a guessed id is a run that
 * fails.
 */
export interface ModelOption {
  readonly id: string
  readonly label: string
  readonly description: string
}

export const EFFORT_LEVELS = ['low', 'medium', 'high'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

export const EFFORT_LABEL: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
}

export const DEFAULT_EFFORT: EffortLevel = 'medium'

export interface ProviderCatalog {
  readonly models: ReadonlyArray<ModelOption>
  /** The effort levels the CLI takes, lowest first; empty when it has no such setting. */
  readonly efforts: ReadonlyArray<EffortLevel>
}

export const DEFAULT_MODEL_ID = 'default'

const DEFAULT_MODEL: ModelOption = {
  id: DEFAULT_MODEL_ID,
  label: 'Default',
  description: 'The model the CLI is configured with',
}

export const MODEL_CATALOG: Readonly<Record<ProviderId, ProviderCatalog>> = {
  claude: {
    models: [
      DEFAULT_MODEL,
      { id: 'opus', label: 'Opus', description: "The CLI's opus alias" },
      { id: 'sonnet', label: 'Sonnet', description: "The CLI's sonnet alias" },
      { id: 'haiku', label: 'Haiku', description: "The CLI's haiku alias" },
    ],
    efforts: EFFORT_LEVELS,
  },
  codex: { models: [DEFAULT_MODEL], efforts: EFFORT_LEVELS },
  cursor: { models: [DEFAULT_MODEL], efforts: [] },
}

export function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value)
}

export function isEffortLevel(value: unknown): value is EffortLevel {
  return EFFORT_LEVELS.some((level) => level === value)
}

/** The provider's model with this id, or its `Default` when the id is not one it offers. */
export function findModel(provider: ProviderId, modelId: string): ModelOption {
  const models = MODEL_CATALOG[provider].models
  return models.find((model) => model.id === modelId) ?? models[0] ?? DEFAULT_MODEL
}

/** The effort that applies to this provider: the remembered one if it takes it, else none. */
export function effectiveEffort(provider: ProviderId, effort: EffortLevel): EffortLevel | null {
  return MODEL_CATALOG[provider].efforts.includes(effort) ? effort : null
}

/**
 * What the model chip prints. `Default` alone would not say whose default, and the chip's
 * provider mark is decorative, so the default is named after its provider.
 */
export function modelChipLabel(provider: ProviderId, model: ModelOption): string {
  return model.id === DEFAULT_MODEL_ID
    ? `${PROVIDER_META[provider].shortLabel} default`
    : model.label
}
