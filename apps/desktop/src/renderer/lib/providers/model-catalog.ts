import {
  PROVIDER_EFFORTS,
  PROVIDER_IDS,
  type ProviderEffort,
  type ProviderId,
  type ProviderModel,
} from '@adamant/desktop-contract'
import { PROVIDER_META } from '@/lib/providers/provider-meta'

/**
 * What the Agent prompt can ask a coding-agent CLI for. The lists come from each CLI for the
 * account in use (main reads Codex's model cache and asks `cursor-agent models`); these are only
 * what is offered before that answer arrives or when it cannot be read. `Default` leaves the
 * choice to the CLI's own configuration.
 */
export type ModelOption = ProviderModel

export const EFFORT_LEVELS = PROVIDER_EFFORTS
export type EffortLevel = ProviderEffort

export const EFFORT_LABEL: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

export const DEFAULT_EFFORT: EffortLevel = 'medium'

export const DEFAULT_MODEL_ID = 'default'

const ALL: EffortLevel[] = [...EFFORT_LEVELS]

const DEFAULT_MODEL: ModelOption = {
  id: DEFAULT_MODEL_ID,
  label: 'Default',
  description: 'The model the CLI is configured with',
  efforts: ALL,
}

export const FALLBACK_MODELS: Readonly<Record<ProviderId, ReadonlyArray<ModelOption>>> = {
  claude: [
    DEFAULT_MODEL,
    { id: 'opus', label: 'Opus', description: 'The newest Opus', efforts: ALL },
    { id: 'sonnet', label: 'Sonnet', description: 'The newest Sonnet', efforts: ALL },
    { id: 'haiku', label: 'Haiku', description: 'The newest Haiku', efforts: ALL },
    { id: 'fable', label: 'Fable', description: 'The newest Fable', efforts: ALL },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'claude-opus-5-5', efforts: ALL },
    { id: 'claude-fable-5-5', label: 'Fable 5.5', description: 'claude-fable-5-5', efforts: ALL },
    {
      id: 'claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      description: 'claude-sonnet-5-5',
      efforts: ALL,
    },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'claude-haiku-5-5', efforts: ALL },
  ],
  codex: [{ ...DEFAULT_MODEL, efforts: ['low', 'medium', 'high', 'xhigh'] }],
  cursor: [{ ...DEFAULT_MODEL, efforts: [] }],
  openrouter: [
    {
      id: 'default',
      label: 'Choose model',
      description: 'Select a model from the OpenRouter catalog',
      efforts: [],
    },
  ],
}

export function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value)
}

export function isEffortLevel(value: unknown): value is EffortLevel {
  return EFFORT_LEVELS.some((level) => level === value)
}

/** What `--model` can take: a model id or a Cursor parameterised id. Anything else is dropped. */
export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/[\]=,-]{0,127}$/.test(value)
}

/**
 * The model with this id in the list. One the list does not have (an account that lost it, a
 * list not loaded yet) is kept by name rather than silently swapped for another model.
 */
export function findModel(models: ReadonlyArray<ModelOption>, modelId: string): ModelOption {
  const found = models.find((model) => model.id === modelId)
  if (found) return found
  if (modelId !== DEFAULT_MODEL_ID && isModelId(modelId)) {
    return { id: modelId, label: modelId, description: 'Not in this account’s list', efforts: [] }
  }
  return models[0] ?? DEFAULT_MODEL
}

/**
 * The effort that applies to a model: the remembered one when the model takes it, else the
 * nearest level it does take, else none for a model without the setting.
 */
export function effectiveEffort(model: ModelOption, effort: EffortLevel): EffortLevel | null {
  if (model.efforts.length === 0) return null
  if (model.efforts.includes(effort)) return effort
  const wanted = EFFORT_LEVELS.indexOf(effort)
  let best: EffortLevel | null = null
  for (const level of model.efforts) {
    if (
      best === null ||
      Math.abs(EFFORT_LEVELS.indexOf(level) - wanted) <
        Math.abs(EFFORT_LEVELS.indexOf(best) - wanted)
    )
      best = level
  }
  return best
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
