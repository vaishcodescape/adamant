import { HealModelIdSchema, type HealEffort } from '@adamant/contract'
import { type HealProvider, type HealProviderCatalog } from '@adamant/desktop-contract'

/** A catalog or CLI model before ids and efforts are checked against what a heal can save. */
interface HealModelSource {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly efforts: readonly string[]
}

export interface HealListedModel {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly efforts: HealEffort[]
}

const HEAL_EFFORTS: readonly HealEffort[] = ['low', 'medium', 'high', 'xhigh']

export function defaultHealModel(
  provider: HealProvider,
  label: string,
  catalog: { readonly via?: string } | undefined,
): HealListedModel {
  return {
    id: '',
    label: `${label} default`,
    description: catalog?.via ? `Runs on the ${catalog.via}` : 'The model it is configured with',
    efforts: provider === 'cursor' ? [] : [...HEAL_EFFORTS],
  }
}

/**
 * `default` is the CLI's own configuration, which this picker already offers as an empty id.
 * Any other id has to pass `HealModelIdSchema` or the repository save rejects it.
 */
function healModelId(id: string): string | null {
  if (id.trim() === 'default') return null
  const parsed = HealModelIdSchema.safeParse(id)
  return parsed.success ? parsed.data : null
}

function isHealEffort(value: string): value is HealEffort {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh'
}

/** Family names such as `opus`, `sonnet`, and `auto` name no version, so a heal cannot pin them. */
function versionedModelId(id: string): boolean {
  return /\d/.test(id)
}

function listed(model: HealModelSource): HealListedModel | null {
  const id = healModelId(model.id)
  if (id === null || !versionedModelId(id)) return null
  const label = model.label.trim().slice(0, 200)
  const description = (model.description ?? id).trim().slice(0, 200)
  return {
    id,
    label: label.length > 0 ? label : id,
    description: description.length > 0 ? description : id,
    efforts: model.efforts.filter(isHealEffort),
  }
}

/**
 * Models the heal picker can offer. A desktop heal runs on the CLI installed here, so that
 * CLI's models are listed even when the worker catalog has its own (often only a default or
 * the worker's models). Ids the heal schema would reject are left out, so a click can be saved.
 * `default` is the CLI's own configuration, which the picker already offers as an empty id.
 */
export function healModelOptions(
  provider: HealProvider,
  label: string,
  catalog:
    | (Omit<HealProviderCatalog, 'models'> & {
        readonly models?: readonly HealModelSource[]
      })
    | undefined,
  local: readonly HealModelSource[],
): HealListedModel[] {
  const seen = new Set<string>()
  const source: HealListedModel[] = []
  const add = (model: HealModelSource): void => {
    const next = listed(model)
    if (next === null || seen.has(next.id)) return
    seen.add(next.id)
    source.push(next)
  }
  for (const model of local) add(model)
  for (const model of catalog?.models ?? []) add(model)
  return [defaultHealModel(provider, label, catalog), ...source]
}

/**
 * A missing worker catalog must not lock the list when the CLI is installed here. The heal can
 * run on that CLI.
 */
export function healModelsEnabled(workerMissing: boolean, installedLocally: boolean): boolean {
  return !workerMissing || installedLocally
}
