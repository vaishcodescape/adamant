// The heal's Model chip. A desktop heal runs on the CLI installed here, so the list is that CLI's
// models — the same ones the Agent picker reads — plus any the worker catalog adds. A provider
// installed locally stays selectable when the worker catalog marks it unavailable.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  HEAL_PROVIDERS,
  PROVIDER_SHORT_LABELS,
  type HealEffort,
  type HealModelChoice,
  type HealProvider,
  type HealProviderCatalog,
} from '@adamant/desktop-contract'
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
import { useDetectedProvidersQuery } from '@/hooks/api/use-app'
import { useSignedIn } from '@/hooks/api/use-auth-status'
import { useProviderModels } from '@/hooks/api/use-provider-profiles'
import { desktopBridge } from '@/lib/api/data-client'
import { type ModelOption } from '@/lib/providers/model-catalog'
import { healModelOptions, healModelsEnabled } from '@/components/home/pickers/heal-model-options'
import { isProviderEnabled } from '@/lib/providers/provider-enablement'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'
import { cn } from '@/lib/utils'

const HEAL_EFFORTS: readonly HealEffort[] = ['low', 'medium', 'high', 'xhigh']
const HEAL_EFFORT_LABEL: Readonly<Record<HealEffort, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
}

const RAIL: readonly HealProvider[] = ['claude', 'codex', 'cursor']

export const HEAL_PROVIDER_LABEL: Readonly<Record<HealProvider, string>> = PROVIDER_SHORT_LABELS

const PICKER_BODY_HEIGHT = 'h-[min(var(--radix-popover-content-available-height),18rem)]'

/** The provider a heal with none chosen runs on: the worker's first runnable one, in its order. */
export function defaultHealProvider(catalog: readonly HealProviderCatalog[]): HealProvider {
  return (
    HEAL_PROVIDERS.find((id) => catalog.some((item) => item.provider === id && item.available)) ??
    HEAL_PROVIDERS[0]
  )
}

/** "until 3:40 PM" for a limit that resets today, with the date when it is later than that. */
export function limitLabel(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const sameDay = at.toDateString() === now.toDateString()
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return sameDay
    ? `until ${time}`
    : `until ${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

export function useHealCatalog() {
  const signedIn = useSignedIn()
  return useQuery({
    queryKey: ['heal-models'],
    queryFn: async (): Promise<HealProviderCatalog[]> => {
      const bridge = desktopBridge()
      return bridge === null ? [] : bridge.listHealModels()
    },
    enabled: signedIn,
    staleTime: 60_000,
    retry: false,
  })
}

function modelsFor(
  provider: HealProvider,
  catalog: HealProviderCatalog | undefined,
  local: readonly ModelOption[],
): ModelOption[] {
  return healModelOptions(provider, HEAL_PROVIDER_LABEL[provider], catalog, local)
}

/** Maps structured unavailability reasons to clear user-facing guidance. */
export function describeUnavailableReason(
  entry: HealProviderCatalog | undefined,
  provider: HealProvider,
): string {
  if (!entry) return 'Not available'
  if (entry.reasonCode) {
    switch (entry.reasonCode) {
      case 'signed_out':
        return `Sign in with the ${HEAL_PROVIDER_LABEL[provider]} CLI`
      case 'subscription_expired':
        return 'Subscription expired'
      case 'not_installed':
        // The worker's reason names the binary and how to install it; keep that guidance.
        return entry.reason ?? 'CLI not installed'
      case 'worker_unconfigured':
        return 'Worker has no provider configured'
      case 'invalid_key':
        return 'Invalid API key'
      case 'rate_limited':
        return 'Rate limited'
    }
  }
  return entry.reason ?? 'Not available'
}

/** The Model chip and popover for a heal, controlled by the caller. */
export function HealModelPicker(props: {
  readonly disabled: boolean
  /** A heal's choice; an absent provider is the worker's first runnable one. */
  readonly value: Partial<HealModelChoice>
  readonly onChange: (next: HealModelChoice) => void
  readonly testId?: string
  readonly label?: string
}): ReactNode {
  const catalog = useHealCatalog()
  const detected = useDetectedProvidersQuery()
  const claudeLocal = useProviderModels('claude')
  const codexLocal = useProviderModels('codex')
  const cursorLocal = useProviderModels('cursor')
  const localModels: Readonly<Record<HealProvider, readonly ModelOption[]>> = {
    claude: claudeLocal.models,
    codex: codexLocal.models,
    cursor: cursorLocal.models,
    openrouter: [],
  }
  const installed = (id: HealProvider): boolean =>
    detected.data?.some((item) => item.id === id && item.installed) ?? false
  const entries = catalog.data ?? []
  const entry = (provider: HealProvider) => entries.find((item) => item.provider === provider)
  // A provider switched off in Settings is left out of the Agent picker; the heal picker follows.
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const rail = RAIL.filter((id) => isProviderEnabled(id, disabledProviderIds))
  const requested = props.value.provider ?? defaultHealProvider(entries)
  const provider: HealProvider = rail.includes(requested) ? requested : (rail[0] ?? requested)
  const effort = props.value.effort ?? 'high'

  const fetching = catalog.isPending && catalog.fetchStatus === 'fetching'
  const reach = (id: HealProvider): ProviderAvailability => {
    const found = entry(id)
    const workerMissing = found !== undefined && !found.available
    if (found !== undefined && healModelsEnabled(workerMissing, installed(id))) return 'installed'
    if (found !== undefined) return 'missing'
    if (installed(id)) return 'installed'
    return fetching ? 'checking' : 'unknown'
  }
  const availability: ProviderAvailabilityMap = {
    claude: reach('claude'),
    codex: reach('codex'),
    cursor: reach('cursor'),
    openrouter: reach('openrouter'),
  }

  const [open, setOpen] = useState(false)
  const [browsedTab, setBrowsed] = useState<HealProvider>(provider)
  const browsed = rail.includes(browsedTab) ? browsedTab : provider

  const models = modelsFor(provider, entry(provider), localModels[provider])
  // A saved id from another provider (a GPT model while Claude is selected) is not this list.
  const chosen = models.find((model) => model.id === (props.value.model ?? '')) ?? models[0]
  if (chosen === undefined) return null
  const efforts = chosenEfforts(provider, models, chosen.id)
  const effortStep: EffortStep = {
    label: HEAL_EFFORT_LABEL[effort],
    index: Math.max(0, efforts.indexOf(effort)),
    count: efforts.length,
  }
  const unavailable = availability[provider] === 'missing'
  const limitedUntil = entry(provider)?.limitedUntil
  const summary = [
    HEAL_PROVIDER_LABEL[provider],
    chosen.label,
    efforts.length > 0 ? `effort ${effortStep.label}` : null,
    unavailable ? 'not available to the heal worker' : null,
    limitedUntil ? `at its usage limit ${limitLabel(limitedUntil)}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(', ')

  const describe = (id: HealProvider): ProviderRailDescription => ({
    label: HEAL_PROVIDER_LABEL[id],
    unavailable: describeUnavailableReason(entry(id), id),
  })

  // Moving to another model keeps the effort when that model takes it, else the nearest default.
  const select = (next: HealProvider, modelId: string): void => {
    const allowed = chosenEfforts(next, modelsFor(next, entry(next), localModels[next]), modelId)
    const fallback = allowed.includes('high') ? 'high' : (allowed[0] ?? 'high')
    props.onChange({
      provider: next,
      ...(modelId ? { model: modelId } : {}),
      ...(allowed.length === 0 ? {} : { effort: allowed.includes(effort) ? effort : fallback }),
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
            data-testid={props.testId ?? 'heal-model'}
          />
        </PopoverTrigger>
      </NarrowOnlyTooltip>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        role="dialog"
        aria-label={props.label ?? 'Select healing model'}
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
            providers={rail}
            activeProvider={browsed}
            availability={availability}
            describe={describe}
            onBrowse={(next) => {
              setBrowsed(next)
              // Like the Agent picker, a provider that can run becomes the choice when opened,
              // on its default model.
              if (next !== provider && availability[next] !== 'missing') select(next, '')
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
            entry={entry(browsed)}
            missing={availability[browsed] === 'missing' || !rail.includes(browsed)}
            localModels={localModels[browsed]}
            checking={availability[browsed] === 'checking'}
            note={describe(browsed).unavailable}
            catalogError={catalog.isError}
            effort={effort}
            onSelect={(next, model) => {
              select(next, model)
              setOpen(false)
            }}
            onEffortChange={(next) =>
              props.onChange({
                provider,
                ...(props.value.model ? { model: props.value.model } : {}),
                effort: next,
              })
            }
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function isHealEffort(value: string): value is HealEffort {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh'
}

/** Cursor puts effort in the model's id, so it has no effort setting of its own. */
function chosenEfforts(
  provider: HealProvider,
  models: readonly ModelOption[],
  modelId: string,
): HealEffort[] {
  if (provider === 'cursor') return []
  const model = models.find((item) => item.id === modelId)
  const efforts = (model?.efforts ?? []).filter(isHealEffort)
  return efforts.length > 0 ? efforts : [...HEAL_EFFORTS]
}

function BrowsedProvider(props: {
  readonly browsed: HealProvider
  readonly selectedProvider: HealProvider
  readonly selectedModel: string
  readonly entry: HealProviderCatalog | undefined
  readonly missing: boolean
  readonly localModels: readonly ModelOption[]
  readonly checking: boolean
  readonly note: string
  readonly catalogError: boolean
  readonly effort: HealEffort
  readonly onSelect: (provider: HealProvider, model: string) => void
  readonly onEffortChange: (effort: HealEffort) => void
}): ReactNode {
  const { browsed } = props
  const models = modelsFor(browsed, props.entry, props.localModels)
  const selected = browsed === props.selectedProvider
  const efforts = chosenEfforts(browsed, models, selected ? props.selectedModel : '')
  const limitedUntil = props.entry?.limitedUntil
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
      ) : props.entry?.via || limitedUntil ? (
        <p
          data-testid="heal-model-via"
          className="shrink-0 border-b px-3 py-2 text-ui-xs text-muted-foreground"
        >
          {props.entry?.via ? `Runs on the ${props.entry.via}.` : null}
          {limitedUntil ? ` At its usage limit ${limitLabel(limitedUntil)}.` : null}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        <div
          role="listbox"
          aria-label={`${HEAL_PROVIDER_LABEL[browsed]} healing models`}
          className="flex h-full flex-col gap-0.5 overflow-y-auto overscroll-contain p-1"
        >
          {props.missing
            ? null
            : models.map((model) => (
                <HarnessModelPickerItem
                  key={model.id || 'default'}
                  model={model}
                  selected={selected && model.id === props.selectedModel}
                  disabled={false}
                  onSelect={(next) => props.onSelect(browsed, next.id)}
                />
              ))}
        </div>
      </div>
      <EffortFooter
        levels={efforts}
        labels={HEAL_EFFORT_LABEL}
        value={selected && efforts.length > 0 ? props.effort : null}
        disabled={props.missing || !selected || efforts.length === 0}
        onChange={props.onEffortChange}
      />
    </div>
  )
}
