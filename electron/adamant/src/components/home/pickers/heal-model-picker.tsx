// The heal's Model chip: the same provider rail, model list and effort footer as the Agent
// prompt's picker, filled from the heal worker's catalogue instead of the CLIs'. Heals call model
// APIs from the worker, so a provider is offered when the worker has a credential for it, not
// when its CLI is installed, and Cursor, which has no model API, is listed but never selectable.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  type HealEffort,
  type HealModelSettings,
  type HealProvider,
  type HealProviderCatalog,
  type ProviderId,
} from '@adamant/shared'
import { openSettingsSection } from '@/components/home/data/composer-options'
import { HarnessModelPickerItem } from '@/components/home/pickers/harness-model-picker-item'
import {
  EffortFooter,
  ProviderRail,
  type ProviderRailDescription,
} from '@/components/home/pickers/harness-model-picker-panel'
import {
  HarnessModelTrigger,
  type EffortStep,
} from '@/components/home/pickers/harness-model-trigger'
import {
  type ProviderAvailability,
  type ProviderAvailabilityMap,
} from '@/components/home/pickers/provider-availability'
import { NarrowOnlyTooltip } from '@/components/home/toolbar/narrow-only-tooltip'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useDataSource } from '@/hooks/api/use-auth-status'
import { desktopBridge } from '@/lib/api/data-client'
import { type ModelOption } from '@/lib/providers/model-catalog'
import { cn } from '@/lib/utils'

const HEAL_EFFORTS: readonly HealEffort[] = ['low', 'medium', 'high', 'xhigh']
const HEAL_EFFORT_LABEL: Readonly<Record<HealEffort, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
}

const RAIL: readonly ProviderId[] = ['claude', 'codex', 'cursor']

/** Heals use the provider's model API, so these name the API rather than the CLI. */
const HEAL_PROVIDER_LABEL: Readonly<Record<ProviderId, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
}

const CURSOR_NOTE = 'Cursor has no model API that heals can call.'

/** What a heal asks for when no model was picked: the worker default, or Claude's first model. */
const CODEX_DEFAULT: ModelOption = {
  id: '',
  label: 'Codex default',
  description: 'The model the heal worker is configured with',
  efforts: ['low', 'medium', 'high', 'xhigh'],
}

const PICKER_BODY_HEIGHT = 'h-[min(var(--radix-popover-content-available-height),18rem)]'

function isHealProvider(provider: ProviderId): provider is HealProvider {
  return provider === 'claude' || provider === 'codex'
}

function useHealCatalog() {
  const source = useDataSource()
  return useQuery({
    queryKey: ['heal-models', source],
    queryFn: async (): Promise<HealProviderCatalog[]> => {
      const bridge = desktopBridge()
      return bridge === null ? [] : bridge.listHealModels()
    },
    enabled: source === 'live',
    staleTime: 60_000,
    retry: false,
  })
}

/** A Claude heal with no model picked runs on the worker's Claude default, Opus 5.5. */
const CLAUDE_DEFAULT: ModelOption = {
  id: '',
  label: 'Claude default',
  description: 'Opus 5.5 unless another model is picked',
  efforts: ['low', 'medium', 'high', 'xhigh'],
}

function modelsFor(provider: ProviderId, catalog: HealProviderCatalog | undefined): ModelOption[] {
  const listed = (catalog?.models ?? []).map((model) => ({
    id: model.id,
    label: model.label,
    description: model.id,
    efforts: model.efforts,
  }))
  if (provider === 'codex') return [CODEX_DEFAULT, ...listed]
  return provider === 'claude' ? [CLAUDE_DEFAULT, ...listed] : listed
}

/** The Model chip and popover for a heal, controlled by the caller. */
export function HealModelPicker(props: {
  readonly disabled: boolean
  readonly value: HealModelSettings
  readonly onChange: (next: HealModelSettings) => void
}): ReactNode {
  const catalog = useHealCatalog()
  const entries = catalog.data ?? []
  const entry = (provider: ProviderId) => entries.find((item) => item.provider === provider)
  const provider: HealProvider = props.value.provider ?? 'codex'
  const effort = props.value.effort ?? 'high'

  const fetching = catalog.isPending && catalog.fetchStatus === 'fetching'
  const reach = (id: HealProvider): ProviderAvailability => {
    const found = entry(id)
    if (found) return found.available ? 'installed' : 'missing'
    return fetching ? 'checking' : 'unknown'
  }
  const availability: ProviderAvailabilityMap = {
    claude: reach('claude'),
    codex: reach('codex'),
    cursor: 'missing',
  }

  const [open, setOpen] = useState(false)
  const [browsedTab, setBrowsed] = useState<ProviderId>(provider)
  const browsed = RAIL.includes(browsedTab) ? browsedTab : provider

  const models = modelsFor(provider, entry(provider))
  const chosen =
    models.find((model) => model.id === (props.value.model ?? '')) ??
    (props.value.model
      ? {
          id: props.value.model,
          label: props.value.model,
          description: props.value.model,
          efforts: [],
        }
      : (models[0] ?? (provider === 'claude' ? CLAUDE_DEFAULT : CODEX_DEFAULT)))
  const efforts = chosenEfforts(entry(provider), chosen.id)
  const effortStep: EffortStep = {
    label: HEAL_EFFORT_LABEL[effort],
    index: Math.max(0, efforts.indexOf(effort)),
    count: efforts.length,
  }
  const unavailable = availability[provider] === 'missing'
  const summary = [
    HEAL_PROVIDER_LABEL[provider],
    chosen.label,
    `effort ${effortStep.label}`,
    unavailable ? 'not available to the heal worker' : null,
  ]
    .filter((part): part is string => part !== null)
    .join(', ')

  const describe = (id: ProviderId): ProviderRailDescription => ({
    label: HEAL_PROVIDER_LABEL[id],
    unavailable: id === 'cursor' ? CURSOR_NOTE : (entry(id)?.reason ?? 'Not available'),
  })

  // Moving to another model keeps the effort when that model takes it, else the nearest default.
  const select = (next: HealProvider, modelId: string): void => {
    const allowed = chosenEfforts(entry(next), modelId)
    const fallback = allowed.includes('high') ? 'high' : (allowed[0] ?? 'high')
    props.onChange({
      provider: next,
      ...(modelId ? { model: modelId } : {}),
      effort: allowed.includes(effort) ? effort : fallback,
    })
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setBrowsed(provider)
      }}
    >
      <NarrowOnlyTooltip label={summary}>
        <PopoverTrigger asChild>
          <HarnessModelTrigger
            providerId={provider}
            label={chosen.label}
            summary={summary}
            effort={effortStep}
            unavailable={unavailable}
            disabled={props.disabled}
            data-testid="heal-model"
          />
        </PopoverTrigger>
      </NarrowOnlyTooltip>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        role="dialog"
        aria-label="Select healing model"
        layout="bare"
        className={cn(PICKER_BODY_HEIGHT, 'w-[min(86vw,24rem)] overflow-hidden')}
        onOpenAutoFocus={(event) => {
          const content = event.currentTarget
          if (!(content instanceof HTMLElement)) return
          const target =
            content.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
            content.querySelector<HTMLElement>('[role="option"]')
          if (target === null) return
          event.preventDefault()
          target.focus()
        }}
      >
        <div className="grid min-h-0 flex-1 grid-cols-[3rem_minmax(0,1fr)] overflow-hidden">
          <ProviderRail
            providers={RAIL}
            activeProvider={browsed}
            availability={availability}
            describe={describe}
            onBrowse={(next) => {
              setBrowsed(next)
              // Like the Agent picker, a provider that can run becomes the choice when opened,
              // on its default model.
              if (isHealProvider(next) && next !== provider && availability[next] !== 'missing')
                select(next, '')
            }}
            onOpenProviderSettings={() => {
              setOpen(false)
              openSettingsSection('providers')
            }}
          />
          <BrowsedProvider
            browsed={browsed}
            selectedProvider={provider}
            selectedModel={chosen.id}
            entry={isHealProvider(browsed) ? entry(browsed) : undefined}
            missing={availability[browsed] === 'missing'}
            checking={availability[browsed] === 'checking'}
            note={describe(browsed).unavailable}
            catalogError={catalog.isError}
            effort={effort}
            onSelect={(next, model) => {
              select(next, model)
              setOpen(false)
            }}
            onEffortChange={(next) => props.onChange({ ...props.value, provider, effort: next })}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function chosenEfforts(catalog: HealProviderCatalog | undefined, modelId: string): HealEffort[] {
  const model = catalog?.models.find((item) => item.id === modelId)
  return model && model.efforts.length > 0 ? model.efforts : [...HEAL_EFFORTS]
}

function BrowsedProvider(props: {
  readonly browsed: ProviderId
  readonly selectedProvider: HealProvider
  readonly selectedModel: string
  readonly entry: HealProviderCatalog | undefined
  readonly missing: boolean
  readonly checking: boolean
  readonly note: string
  readonly catalogError: boolean
  readonly effort: HealEffort
  readonly onSelect: (provider: HealProvider, model: string) => void
  readonly onEffortChange: (effort: HealEffort) => void
}): ReactNode {
  const { browsed } = props
  const models = modelsFor(browsed, props.entry)
  const runnable = isHealProvider(browsed)
  const efforts =
    runnable && browsed === props.selectedProvider
      ? chosenEfforts(props.entry, props.selectedModel)
      : HEAL_EFFORTS
  return (
    <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-ui-xs">
        <span className="truncate font-medium text-foreground">{HEAL_PROVIDER_LABEL[browsed]}</span>
        {props.checking ? <MutedAgentSpinner /> : null}
      </div>
      {props.missing || props.catalogError ? (
        <p
          role="status"
          data-testid="heal-model-unavailable"
          className="shrink-0 border-b px-3 py-2 text-ui-xs text-muted-foreground"
        >
          {props.catalogError ? 'The heal model list could not be loaded.' : props.note}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        <div
          role="listbox"
          aria-label={`${HEAL_PROVIDER_LABEL[browsed]} healing models`}
          className="flex h-full flex-col gap-0.5 overflow-y-auto overscroll-contain p-1"
        >
          {runnable
            ? models.map((model) => (
                <HarnessModelPickerItem
                  key={model.id || 'default'}
                  model={model}
                  selected={browsed === props.selectedProvider && model.id === props.selectedModel}
                  disabled={props.missing}
                  onSelect={(next) => props.onSelect(browsed, next.id)}
                />
              ))
            : null}
        </div>
      </div>
      <EffortFooter
        levels={efforts}
        labels={HEAL_EFFORT_LABEL}
        value={runnable && browsed === props.selectedProvider ? props.effort : null}
        disabled={props.missing || !runnable || browsed !== props.selectedProvider}
        onChange={props.onEffortChange}
      />
    </div>
  )
}
