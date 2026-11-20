import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Settings } from 'lucide-react'
import { type ProviderId } from '@adamant/desktop-contract'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import { HarnessModelPickerItem } from '@/components/home/pickers/harness-model-picker-item'
import {
  type ProviderAvailability,
  type ProviderAvailabilityMap,
} from '@/components/home/pickers/provider-availability'
import { ProviderAccountSwitch } from '@/components/providers/provider-account-switch'
import { Input } from '@/components/ui/input'
import { ProviderIcon } from '@/components/providers/provider-icon'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { PopoverContent } from '@/components/ui/popover'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useProviderModels } from '@/hooks/api/use-provider-profiles'
import {
  EFFORT_LABEL,
  effectiveEffort,
  findModel,
  type EffortLevel,
  type ModelOption,
} from '@/lib/providers/model-catalog'
import { PROVIDER_META } from '@/lib/providers/provider-meta'
import { cn } from '@/lib/utils'

interface HarnessModelPickerPanelProps {
  /** The providers the rail offers: the ones switched on in Settings, in provider order. */
  readonly providers: ReadonlyArray<ProviderId>
  /** The provider whose models the list shows. */
  readonly browsedProvider: ProviderId
  /** The provider the prompt will run on; differs from the browsed one for a missing CLI. */
  readonly selectedProvider: ProviderId
  /** The model chosen under the browsed provider. */
  readonly browsedModelId: string
  readonly effort: EffortLevel
  readonly availability: ProviderAvailabilityMap
  readonly onBrowse: (provider: ProviderId) => void
  readonly onSelectModel: (provider: ProviderId, model: ModelOption) => void
  readonly onEffortChange: (effort: EffortLevel) => void
  readonly onOpenProviderSettings: () => void
}

/**
 * The picker's own box. One height for every provider, so switching between a short list and
 * Cursor's long one does not resize the popover under the pointer.
 */
const PICKER_BODY_HEIGHT = 'h-[min(var(--radix-popover-content-available-height),22rem)]'

/** Arrow keys walk a vertical run of sibling controls, as a tablist and a listbox both do. */
function moveFocus(event: KeyboardEvent<HTMLElement>, selector: string): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(selector))
  const index = items.findIndex((item) => item === document.activeElement)
  if (index < 0) return
  event.preventDefault()
  const step = event.key === 'ArrowDown' ? 1 : -1
  items[Math.max(0, Math.min(index + step, items.length - 1))]?.focus()
}

/** The picker's popover: the provider rail, the model list and the effort footer. */
export function HarnessModelPickerPanel(props: HarnessModelPickerPanelProps): ReactNode {
  const { browsedProvider, selectedProvider, browsedModelId, effort, availability } = props
  const focusEditor = useFocusComposerEditor()
  // Set by the rail's Settings gear for the close it causes: that close must not pull focus
  // back to the prompt, which sits behind the Settings surface the gear just opened.
  const openingSettingsRef = useRef(false)
  const list = useProviderModels(browsedProvider)
  const [search, setSearch] = useState('')
  const filtered = list.models.filter(
    (model) =>
      browsedProvider !== 'openrouter' ||
      `${model.id} ${model.label}`.toLowerCase().includes(search.toLowerCase()),
  )
  const browsedModel = findModel(list.models, browsedModelId)
  const browsedAvailability = availability[browsedProvider]
  const missing = browsedAvailability === 'missing'
  const label = PROVIDER_META[browsedProvider].label

  return (
    <PopoverContent
      side="bottom"
      align="start"
      sideOffset={8}
      collisionPadding={12}
      role="dialog"
      aria-label="Select model"
      layout="bare"
      className={cn(PICKER_BODY_HEIGHT, 'w-[min(86vw,24rem)] overflow-hidden')}
      // Open on the chosen model rather than the first rail tab, so Enter and the arrow keys
      // start from what is selected.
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
      // Return focus to the editor (not the trigger pill) on close so the user can keep typing
      // after picking a model.
      onCloseAutoFocus={(event) => {
        if (openingSettingsRef.current) {
          openingSettingsRef.current = false
          event.preventDefault()
          return
        }
        if (focusEditor()) event.preventDefault()
      }}
    >
      <div className="grid min-h-0 flex-1 grid-cols-[3rem_minmax(0,1fr)] overflow-hidden">
        <ProviderRail
          providers={props.providers}
          activeProvider={browsedProvider}
          availability={availability}
          onBrowse={props.onBrowse}
          onOpenProviderSettings={() => {
            openingSettingsRef.current = true
            props.onOpenProviderSettings()
          }}
        />
        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
          <ProviderStatusLine
            provider={browsedProvider}
            availability={browsedAvailability}
            loading={list.loading}
          />
          {list.error !== null && !missing ? (
            <p
              role="status"
              data-testid="model-picker-list-error"
              className="shrink-0 border-b px-3 py-1.5 text-ui-xs text-muted-foreground"
            >
              {list.error}
            </p>
          ) : null}
          {browsedProvider === 'openrouter' ? (
            <div className="shrink-0 border-b p-2">
              <Input
                aria-label="Search OpenRouter models"
                placeholder="Search models or vendors…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-hidden">
            <div
              role="listbox"
              aria-label={`${label} models`}
              className="flex h-full flex-col gap-0.5 overflow-y-auto overscroll-contain p-1"
              onKeyDown={(event) => moveFocus(event, '[role="option"]')}
            >
              {filtered.map((model, index) => (
                <div key={model.id} role="presentation">
                  {browsedProvider === 'openrouter' &&
                  model.id !== 'default' &&
                  model.id.split('/')[0] !== filtered[index - 1]?.id.split('/')[0] ? (
                    <div className="px-2 pt-3 pb-1 text-ui-xs font-medium text-muted-foreground">
                      {model.id.split('/')[0]}
                    </div>
                  ) : null}
                  <HarnessModelPickerItem
                    key={model.id}
                    model={model}
                    selected={browsedProvider === selectedProvider && model.id === browsedModelId}
                    disabled={
                      missing || (browsedProvider === 'openrouter' && model.id === 'default')
                    }
                    onSelect={(next) => props.onSelectModel(browsedProvider, next)}
                  />
                </div>
              ))}
              {filtered.length === 0 ? (
                <p role="status" className="p-3 text-ui-sm text-muted-foreground">
                  No models match your search.
                </p>
              ) : null}
            </div>
          </div>
          <EffortFooter
            levels={browsedModel.efforts}
            labels={EFFORT_LABEL}
            value={effectiveEffort(browsedModel, effort)}
            disabled={missing}
            onChange={props.onEffortChange}
          />
        </div>
      </div>
    </PopoverContent>
  )
}

/** How the rail names a provider and says why it cannot be picked. */
export interface ProviderRailDescription {
  readonly label: string
  readonly unavailable: string
}

function describeCli(provider: ProviderId): ProviderRailDescription {
  const meta = PROVIDER_META[provider]
  return { label: meta.label, unavailable: `Not installed · ${meta.binary}` }
}

export function ProviderRail(props: {
  readonly providers: ReadonlyArray<ProviderId>
  readonly activeProvider: ProviderId
  readonly availability: ProviderAvailabilityMap
  readonly onBrowse: (provider: ProviderId) => void
  readonly onOpenProviderSettings: () => void
  /** Defaults to the coding-agent CLIs, whose only blocker is not being installed. */
  readonly describe?: (provider: ProviderId) => ProviderRailDescription
}): ReactNode {
  return (
    // The settings gear is a sibling of the tablist, not a child - only tab
    // elements belong inside `role="tablist"` for correct screen-reader nav.
    <div className="flex min-h-0 flex-col items-center border-r bg-foreground/3 p-1">
      <div
        role="tablist"
        aria-label="Providers"
        aria-orientation="vertical"
        className="no-scrollbar flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto overscroll-contain px-1 pt-1"
        onKeyDown={(event) => moveFocus(event, '[role="tab"]')}
      >
        {props.providers.map((id) => (
          <ProviderRailButton
            key={id}
            provider={id}
            description={(props.describe ?? describeCli)(id)}
            active={id === props.activeProvider}
            availability={props.availability[id]}
            onBrowse={props.onBrowse}
          />
        ))}
      </div>
      <TooltipWrapper label="Provider settings" side="top" sideOffset={undefined} align={undefined}>
        <button
          type="button"
          aria-label="Provider settings"
          onClick={props.onOpenProviderSettings}
          className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <Settings className="size-4" />
        </button>
      </TooltipWrapper>
    </div>
  )
}

function ProviderRailButton(props: {
  readonly provider: ProviderId
  readonly description: ProviderRailDescription
  readonly active: boolean
  readonly availability: ProviderAvailability
  readonly onBrowse: (provider: ProviderId) => void
}): ReactNode {
  const { provider, description, active, availability } = props
  const missing = availability === 'missing'
  return (
    <TooltipWrapper
      label={
        missing ? (
          <span className="flex flex-col">
            <span>{description.label}</span>
            <span className="opacity-70">{description.unavailable}</span>
          </span>
        ) : (
          description.label
        )
      }
      side="right"
      sideOffset={6}
      align={undefined}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-label={
          missing ? `${description.label}, ${description.unavailable}` : description.label
        }
        data-active={active}
        data-missing={missing ? true : undefined}
        className={cn(
          'relative flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
          active
            ? 'bg-primary/10 text-foreground shadow-sm ring-1 ring-primary/25 hover:bg-primary/15 hover:text-foreground'
            : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
          // A missing CLI stays in the rail, dimmed: it can be browsed, and the list says why
          // its models cannot be picked.
          missing && 'opacity-60 hover:opacity-80 data-[active=true]:opacity-75',
        )}
        onClick={() => props.onBrowse(provider)}
      >
        <ProviderIcon providerId={provider} className="size-4" />
      </button>
    </TooltipWrapper>
  )
}

/**
 * Which provider the list is showing, the account it runs as, and whether its CLI was found on
 * this computer.
 */
function ProviderStatusLine(props: {
  readonly provider: ProviderId
  readonly availability: ProviderAvailability
  readonly loading: boolean
}): ReactNode {
  const meta = PROVIDER_META[props.provider]
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-ui-xs">
      <span className="truncate font-medium text-foreground">{meta.label}</span>
      {props.availability === 'missing' ? null : (
        <ProviderAccountSwitch providerId={props.provider} disabled={false} />
      )}
      {props.loading && props.availability !== 'checking' ? <MutedAgentSpinner /> : null}
      {props.availability === 'missing' ? (
        <span
          data-testid="model-picker-not-installed"
          className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        >
          <span className="shrink-0">Not installed</span>
          <code className="truncate rounded-sm bg-foreground/5 px-1 py-0.5 text-code-xs">
            {meta.binary}
          </code>
        </span>
      ) : null}
      {props.availability === 'checking' ? <MutedAgentSpinner /> : null}
    </div>
  )
}

/**
 * The effort levels as a segmented control. A provider with no effort setting has no footer at
 * all, and the list takes the room.
 */
export function EffortFooter<Level extends string>(props: {
  readonly levels: ReadonlyArray<Level>
  readonly labels: Readonly<Record<Level, string>>
  readonly value: Level | null
  readonly disabled: boolean
  readonly onChange: (effort: Level) => void
}): ReactNode {
  if (props.levels.length === 0) return null
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-foreground/3 px-2 py-1.5">
      {/* The fieldset below carries the same name for assistive tech. */}
      <span aria-hidden="true" className="shrink-0 px-1 text-ui-xs text-muted-foreground">
        Effort
      </span>
      <fieldset
        aria-label="Effort"
        disabled={props.disabled}
        className="m-0 flex min-w-0 items-center gap-1 border-0 p-0"
      >
        {props.levels.map((level) => {
          const selected = level === props.value
          return (
            <button
              key={level}
              type="button"
              aria-pressed={selected}
              className={cn(
                'inline-flex shrink-0 items-center rounded-md px-2 py-1 text-ui-xs text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-muted-foreground aria-[pressed=false]:hover:bg-accent/30 aria-[pressed=false]:hover:text-foreground',
                selected && 'bg-accent/70 text-foreground',
              )}
              onClick={() => props.onChange(level)}
            >
              {props.labels[level]}
            </button>
          )
        })}
      </fieldset>
    </div>
  )
}
