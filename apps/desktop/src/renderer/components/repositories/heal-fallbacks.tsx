import { type ReactNode } from 'react'
import { Plus, X } from 'lucide-react'
import {
  HEAL_PROVIDERS,
  MAX_HEAL_FALLBACKS,
  type HealLimitPolicy,
  type HealModelChoice,
  type HealModelSettings,
  type HealProviderCatalog,
} from '@adamant/desktop-contract'
import {
  defaultHealProvider,
  HealModelPicker,
  useHealCatalog,
} from '@/components/home/pickers/heal-model-picker'
import { EnumSelect } from '@/components/settings/settings-enum-select'
import { Button } from '@/components/ui/button'

const LIMIT_POLICY_LABEL: Readonly<Record<HealLimitPolicy, string>> = {
  fallback: 'Use the next fallback',
  wait: 'Wait for the reset',
}

function isLimitPolicy(value: string): value is HealLimitPolicy {
  return value === 'fallback' || value === 'wait'
}

/**
 * The provider a new fallback starts on: one the heal does not use yet, preferring one the
 * worker can run. Null once every provider is in use.
 */
function nextFallback(
  settings: HealModelSettings,
  catalog: readonly HealProviderCatalog[],
): HealModelChoice | null {
  const primary = settings.provider ?? defaultHealProvider(catalog)
  const used = new Set([primary, ...(settings.fallbacks ?? []).map((choice) => choice.provider)])
  const free = HEAL_PROVIDERS.filter((provider) => !used.has(provider))
  const runnable = free.find((provider) =>
    catalog.some((item) => item.provider === provider && item.available),
  )
  const provider = runnable ?? free[0]
  return provider === undefined ? null : { provider }
}

/**
 * What a heal does when its provider reports a usage limit: move on through an ordered list of
 * other providers and models, or wait for the limit to reset. Either way the heal is queued again
 * rather than failed, and the wait spends none of its attempts.
 */
export function HealFallbacks(props: {
  readonly disabled: boolean
  readonly value: HealModelSettings
  readonly onChange: (next: HealModelSettings) => void
}): ReactNode {
  const catalog = useHealCatalog().data ?? []
  const fallbacks = props.value.fallbacks ?? []
  const policy = props.value.onLimit ?? 'fallback'
  const next = nextFallback(props.value, catalog)
  const setFallbacks = (list: HealModelChoice[]): void => {
    const next: HealModelSettings = { ...props.value, fallbacks: list }
    if (list.length === 0) delete next.fallbacks
    props.onChange(next)
  }

  return (
    <div className="flex flex-col gap-2" data-testid="heal-fallbacks">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <span className="text-ui-xs font-medium">At a usage limit</span>
          <span className="text-ui-xs text-muted-foreground">
            {policy === 'wait'
              ? 'Keeps to the healing model and resumes when its limit resets.'
              : 'Tries each fallback in order, and waits only when all of them are limited too.'}
          </span>
        </div>
        <EnumSelect
          labels={LIMIT_POLICY_LABEL}
          value={policy}
          isValue={isLimitPolicy}
          ariaLabel="At a usage limit"
          onValueChange={(onLimit) => props.onChange({ ...props.value, onLimit })}
        />
      </div>
      {policy === 'fallback' ? (
        <ol className="flex flex-col gap-1.5">
          {fallbacks.map((choice, index) => (
            <li
              key={`${choice.provider}:${choice.model ?? ''}:${String(index)}`}
              className="flex items-center justify-between gap-2"
            >
              <span className="text-ui-xs text-muted-foreground tabular-nums">
                Fallback {index + 1}
              </span>
              <span className="flex min-w-0 items-center gap-1">
                <HealModelPicker
                  disabled={props.disabled}
                  value={choice}
                  testId={`heal-fallback-${String(index)}`}
                  label={`Select fallback ${String(index + 1)} model`}
                  onChange={(changed) =>
                    setFallbacks(fallbacks.map((item, at) => (at === index ? changed : item)))
                  }
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={props.disabled}
                  aria-label={`Remove fallback ${String(index + 1)}`}
                  onClick={() => setFallbacks(fallbacks.filter((_, at) => at !== index))}
                >
                  <X />
                </Button>
              </span>
            </li>
          ))}
          {fallbacks.length < MAX_HEAL_FALLBACKS && next !== null ? (
            <li>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={props.disabled}
                data-testid="heal-fallback-add"
                onClick={() => setFallbacks([...fallbacks, next])}
              >
                <Plus />
                Add fallback
              </Button>
            </li>
          ) : null}
        </ol>
      ) : null}
    </div>
  )
}
