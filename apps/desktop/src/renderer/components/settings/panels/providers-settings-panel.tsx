import { useId, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { PROVIDER_IDS, type ProviderId, type ProviderUsage } from '@adamant/desktop-contract'
import { findAccessOption } from '@/components/home/data/composer-options'
import {
  providerAvailability,
  type ProviderAvailability,
} from '@/components/home/pickers/provider-availability'
import { ProviderIcon } from '@/components/providers/provider-icon'
import { SettingsSegmentedControl } from '@/components/settings/controls/settings-segmented-control'
import { ProviderAccountsGroup } from '@/components/settings/panels/provider-accounts-group'
import { PROVIDERS } from '@/components/settings/panels/providers-settings.definitions'
import { EnumSelect } from '@/components/settings/settings-enum-select'
import { SettingsGroup } from '@/components/settings/settings-group'
import {
  SettingsDetailHeader,
  SettingsMasterDetail,
  SettingsMasterSelect,
} from '@/components/settings/settings-master-detail'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { Label } from '@/components/ui/label'
import { useDetectedProvidersQuery } from '@/hooks/api/use-app'
import { useProviderUsageQuery } from '@/hooks/api/use-provider-usage'
import { useIsMobileViewport } from '@/hooks/ui/use-mobile-viewport'
import { useRegionShown } from '@/lib/layout-overrides'
import { useProviderModels } from '@/hooks/api/use-provider-profiles'
import { EFFORT_LABEL, effectiveEffort, findModel } from '@/lib/providers/model-catalog'
import {
  activeProviderId,
  isProviderEnabled,
  providerDisableBlockedReason,
} from '@/lib/providers/provider-enablement'
import { PROVIDER_META } from '@/lib/providers/provider-meta'
import { windowPercentText } from '@/lib/rate-limits/status-bar-window-text'
import {
  relativeTimeInSentence,
  resetAgo,
  tokenReading,
  usageReason,
  usageWindowReadings,
  type UsageWindowReading,
} from '@/lib/rate-limits/usage-reading'
import { rateLimitWindowSeverityTextClassName } from '@/lib/rate-limits/window-severity'
import { formatRelativeTimestamp, formatResetCountdown, useSampledNow } from '@/lib/relative-time'
import { cn } from '@/lib/utils'
import { ACCESS_MODES, useComposerStore, type AccessMode } from '@/stores/composer/composer-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'
import { useUsageStore } from '@/stores/usage/usage-store'

const ACCESS_LABELS: Readonly<Record<AccessMode, string>> = {
  supervised: findAccessOption('supervised').label,
  auto_accept_edits: findAccessOption('auto_accept_edits').label,
  full_access: findAccessOption('full_access').label,
}

function isAccessMode(value: string): value is AccessMode {
  return ACCESS_MODES.some((mode) => mode === value)
}

/** The rail's one word about a provider, or null when there is nothing to flag. */
function railStateWord(enabled: boolean, availability: ProviderAvailability): string | null {
  if (!enabled) return 'off'
  return availability === 'missing' ? 'not found' : null
}

/**
 * Settings ▸ Providers: a rail of the coding-agent CLIs beside the picked one's page. From `md`
 * up the card fills the settings pane and the detail owns the scroll, so switching provider
 * never resizes the box; below it the rail is one select and the settings surface scrolls.
 *
 * The page holds almost no state of its own. A provider's model, the effort and the access mode
 * are the composer's choices, and "Show in status bar" is the usage store's, so a change here
 * is the same change made in the composer's pickers or the usage panel. Only the Enabled switch
 * is saved by this page.
 */
export function ProvidersSettingsPanel(): ReactNode {
  const isMobile = useIsMobileViewport()
  const detected = useDetectedProvidersQuery()
  const availability = providerAvailability(detected.data, detected.isPending)
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  // Opens on the provider the composer would run a prompt on, which is the one most likely to
  // be the reason Settings was opened.
  const [activeId, setActiveId] = useState<ProviderId>(() =>
    activeProviderId(useComposerStore.getState().provider, disabledProviderIds),
  )

  return (
    <SettingsPanelShell
      title={PROVIDERS.page.label}
      // Desktop only: on a phone the description wraps above a select that already says it.
      description={isMobile ? undefined : PROVIDERS.page.description}
      fillHeight={!isMobile}
    >
      <SettingsMasterDetail
        railLabel="Providers"
        mobileSelect={
          <SettingsMasterSelect
            label="Provider"
            value={activeId}
            options={PROVIDER_IDS.map((id) => ({
              value: id,
              label: PROVIDER_META[id].label,
              icon: <ProviderIcon providerId={id} />,
              trailing: null,
            }))}
            onSelect={setActiveId}
          />
        }
        rail={
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            <div className="flex min-w-0 flex-col gap-1">
              {PROVIDER_IDS.map((id) => (
                <ProviderRailButton
                  key={id}
                  providerId={id}
                  selected={id === activeId}
                  stateWord={railStateWord(
                    isProviderEnabled(id, disabledProviderIds),
                    availability[id],
                  )}
                  onSelect={setActiveId}
                />
              ))}
            </div>
          </div>
        }
      >
        {/* Keyed by provider, so a newly picked one starts at the top of its page. */}
        <ProviderDetail
          key={activeId}
          providerId={activeId}
          availability={availability[activeId]}
          path={detected.data?.find((entry) => entry.id === activeId)?.path ?? null}
          detectionError={detected.isError ? detected.error.message : null}
          checking={detected.isFetching}
          onCheckAgain={() => void detected.refetch()}
        />
      </SettingsMasterDetail>
    </SettingsPanelShell>
  )
}

function ProviderRailButton(props: {
  readonly providerId: ProviderId
  readonly selected: boolean
  readonly stateWord: string | null
  readonly onSelect: (providerId: ProviderId) => void
}): ReactNode {
  return (
    <button
      type="button"
      aria-current={props.selected ? 'true' : undefined}
      data-testid={`settings-provider-rail-${props.providerId}`}
      onClick={() => props.onSelect(props.providerId)}
      className={cn(
        'flex h-auto w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2.5 py-2 text-left text-ui-sm break-words whitespace-normal transition-colors focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        props.selected
          ? 'bg-accent text-accent-foreground'
          : 'text-foreground/70 hover:bg-accent/60 hover:text-accent-foreground',
      )}
    >
      <span className="flex min-w-0 items-start gap-2">
        <ProviderIcon providerId={props.providerId} className="mt-0.5 size-4" />
        <span className="min-w-0 break-words whitespace-normal">
          {PROVIDER_META[props.providerId].label}
        </span>
      </span>
      {props.stateWord === null ? null : (
        <span className="min-w-0 pl-6 text-ui-xs break-words whitespace-normal text-muted-foreground">
          {props.stateWord}
        </span>
      )}
    </button>
  )
}

function ProviderDetail(props: {
  readonly providerId: ProviderId
  readonly availability: ProviderAvailability
  /** Where the binary was found, or null. */
  readonly path: string | null
  readonly detectionError: string | null
  readonly checking: boolean
  readonly onCheckAgain: () => void
}): ReactNode {
  const { providerId, availability } = props
  const meta = PROVIDER_META[providerId]
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const enabled = isProviderEnabled(providerId, disabledProviderIds)

  return (
    <div className="flex flex-1 flex-col md:min-h-0">
      <div className="border-b border-border/60 pb-4">
        <SettingsDetailHeader
          title={meta.label}
          badge={
            providerId === 'openrouter' ? (
              <Badge variant="outline">API</Badge>
            ) : (
              <ProviderFoundBadge availability={availability} />
            )
          }
          description={
            providerId === 'openrouter'
              ? 'Connect your OpenRouter account, then choose a model for repository tasks. Calls use your OpenRouter credits.'
              : `The ${meta.binary} command on this computer. Adamant offers it in the composer’s model picker and reads the usage it records.`
          }
          footer={
            enabled ? null : (
              <p
                className="mt-1 text-ui-xs text-muted-foreground"
                data-testid="settings-provider-off-hint"
              >
                Off: {meta.label} is left out of the model picker and the status bar. Its settings
                below are kept.
              </p>
            )
          }
          action={<ProviderEnablementControl providerId={providerId} />}
        />
      </div>
      {/* From `md` up the scroll owner, so the rail and the provider's header stay put. */}
      <div className="-mx-5 flex flex-col gap-4 px-5 pt-4 pb-5 md:min-h-0 md:flex-1 md:overflow-y-auto">
        {providerId !== 'openrouter' ? (
          <SettingsGroup
            group={PROVIDERS.definitions.cli}
            showTitle
            tone="default"
            dataTestId="settings-provider-cli"
            fill={false}
          >
            <SettingsRow
              row={PROVIDERS.definitions.detected}
              status={
                <DetectionStatus
                  providerId={providerId}
                  availability={availability}
                  path={props.path}
                  error={props.detectionError}
                />
              }
              control={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={props.checking}
                  data-testid="settings-provider-check"
                  onClick={props.onCheckAgain}
                >
                  {props.checking ? (
                    <AgentSpinningDots
                      className={undefined}
                      testId={undefined}
                      variant={undefined}
                    />
                  ) : (
                    <RefreshCw />
                  )}
                  Check again
                </Button>
              }
            />
          </SettingsGroup>
        ) : null}
        <ProviderAccountsGroup providerId={providerId} installed={availability === 'installed'} />
        <ProviderDefaultsGroup providerId={providerId} />
        <ProviderUsageGroup providerId={providerId} enabled={enabled} />
      </div>
    </div>
  )
}

function ProviderFoundBadge(props: { readonly availability: ProviderAvailability }): ReactNode {
  switch (props.availability) {
    case 'installed':
      return <Badge variant="success">Found</Badge>
    case 'missing':
      return <Badge variant="muted">Not found</Badge>
    case 'checking':
    case 'unknown':
      // Nothing was looked for yet, or nothing could be: the badge must not guess.
      return null
  }
}

/**
 * The provider's switch and the word that names its state. The last enabled provider keeps its
 * switch on: with none, the model picker would have nothing to offer.
 */
function ProviderEnablementControl(props: { readonly providerId: ProviderId }): ReactNode {
  const { providerId } = props
  const id = useId()
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const setProviderEnabled = useProviderSettingsStore((state) => state.setProviderEnabled)
  const enabled = isProviderEnabled(providerId, disabledProviderIds)
  const blockedReason = providerDisableBlockedReason(providerId, disabledProviderIds)
  return (
    <div
      data-settings-anchor={PROVIDERS.definitions.enabled.anchor ?? undefined}
      className="flex shrink-0 items-center gap-2 rounded-md text-ui-sm"
    >
      {/* Body weight: the switch beside it is the emphasis, this only names its state. */}
      <Label htmlFor={id} variant="muted" className="font-normal">
        {enabled ? 'Enabled' : 'Disabled'}
      </Label>
      <TooltipWrapper label={blockedReason} side="top" sideOffset={undefined} align={undefined}>
        {/* The switch stays focusable while it refuses, so the reason can be reached. */}
        <span className="inline-flex">
          <Switch
            id={id}
            checked={enabled}
            aria-disabled={blockedReason !== null || undefined}
            data-testid={`settings-provider-enabled-${providerId}`}
            onCheckedChange={(next) => {
              if (!next && blockedReason !== null) return
              setProviderEnabled(providerId, next)
            }}
          />
        </span>
      </TooltipWrapper>
    </div>
  )
}

/** Where the CLI was found, that it was not, or why nothing could be looked for. */
function DetectionStatus(props: {
  readonly providerId: ProviderId
  readonly availability: ProviderAvailability
  readonly path: string | null
  readonly error: string | null
}): ReactNode {
  const meta = PROVIDER_META[props.providerId]
  const code = 'rounded-sm bg-foreground/5 px-1 py-0.5 text-code-xs text-foreground select-text'
  switch (props.availability) {
    case 'installed':
      return (
        <span data-testid="settings-provider-found">
          Found at <code className={cn(code, 'break-all')}>{props.path ?? meta.binary}</code>
        </span>
      )
    case 'missing':
      return (
        <span data-testid="settings-provider-missing">
          Not found. Install the <code className={code}>{meta.binary}</code> command, then check
          again.
        </span>
      )
    case 'checking':
      return 'Looking for it…'
    case 'unknown':
      return props.error ?? 'Looking for the command runs in the desktop app.'
  }
}

function ProviderDefaultsGroup(props: { readonly providerId: ProviderId }): ReactNode {
  const { providerId } = props
  const meta = PROVIDER_META[providerId]
  const list = useProviderModels(providerId)
  const modelId = useComposerStore((state) => state.models[providerId])
  const effort = useComposerStore((state) => state.effort)
  const setEffort = useComposerStore((state) => state.setEffort)
  const access = useComposerStore((state) => state.access)
  const setAccess = useComposerStore((state) => state.setAccess)
  const model = findModel(list.models, modelId)
  const modelLabels: Record<string, string> = Object.fromEntries(
    [...list.models, model].map((option) => [option.id, option.label]),
  )
  const onlyModel = list.models.length === 1

  return (
    <SettingsGroup
      group={PROVIDERS.definitions.defaults}
      showTitle
      tone="default"
      dataTestId="settings-provider-defaults"
      fill={false}
    >
      <SettingsRow
        row={PROVIDERS.definitions.model}
        status={
          list.error !== null
            ? providerId === 'openrouter'
              ? list.error
              : `${list.error} Until then ${meta.label} runs its default model.`
            : onlyModel
              ? `${meta.label} offers one choice: ${model.description.toLowerCase()}.`
              : undefined
        }
        control={
          onlyModel ? (
            <span className="text-ui-sm font-medium text-foreground">{model.label}</span>
          ) : (
            <EnumSelect
              labels={modelLabels}
              value={model.id}
              isValue={(value): value is string => value in modelLabels}
              // Written with `setState`, not the composer's `setModel`: that one also switches
              // the prompt onto this provider, which choosing a default must not do.
              onValueChange={(next) => {
                useComposerStore.setState((state) => ({
                  models: { ...state.models, [providerId]: findModel(list.models, next).id },
                }))
              }}
              ariaLabel={PROVIDERS.definitions.model.label}
            />
          )
        }
      />
      <SettingsRow
        row={PROVIDERS.definitions.effort}
        status={model.efforts.length === 0 ? `${model.label} has no effort setting.` : undefined}
        control={
          model.efforts.length === 0 ? null : (
            <SettingsSegmentedControl
              value={effectiveEffort(model, effort)}
              options={model.efforts.map((level) => ({
                value: level,
                label: EFFORT_LABEL[level],
              }))}
              onChange={setEffort}
              ariaLabel={PROVIDERS.definitions.effort.label}
              disabled={false}
            />
          )
        }
      />
      <SettingsRow
        row={PROVIDERS.definitions.access}
        status={`${findAccessOption(access).description} One mode, shared by every provider.`}
        control={
          <EnumSelect
            labels={ACCESS_LABELS}
            value={access}
            isValue={isAccessMode}
            onValueChange={setAccess}
            ariaLabel={PROVIDERS.definitions.access.label}
          />
        }
      />
    </SettingsGroup>
  )
}

function ProviderUsageGroup(props: {
  readonly providerId: ProviderId
  readonly enabled: boolean
}): ReactNode {
  const { providerId, enabled } = props
  const usageQuery = useProviderUsageQuery()
  const usage = usageQuery.data?.find((entry) => entry.id === providerId) ?? null
  const hidden = useUsageStore((state) => state.hiddenProviderIds.includes(providerId))
  const setProviderHidden = useUsageStore((state) => state.setProviderHidden)
  const readingsShown = useRegionShown('usageLimits')
  const statusBarHint = !enabled
    ? 'A disabled provider is not drawn in the status bar.'
    : readingsShown
      ? undefined
      : 'Usage readings are switched off in Layout, so nothing is drawn for any provider.'

  return (
    <SettingsGroup
      group={PROVIDERS.definitions.usage}
      showTitle
      tone="default"
      dataTestId="settings-provider-usage"
      fill={false}
    >
      <SettingsRow
        row={PROVIDERS.definitions.statusBar}
        hint={statusBarHint}
        control={
          <Switch
            checked={!hidden}
            disabled={!enabled}
            onCheckedChange={(shown) => setProviderHidden(providerId, !shown)}
            aria-label={`Show ${PROVIDER_META[providerId].label} in the status bar`}
            data-testid={`settings-provider-status-bar-${providerId}`}
          />
        }
      />
      <SettingsRow
        row={PROVIDERS.definitions.reading}
        status={
          <UsageReading
            usage={usage}
            loading={usageQuery.isPending}
            error={usageQuery.isError ? usageQuery.error.message : null}
          />
        }
        control={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={usageQuery.isFetching}
            data-testid="settings-provider-usage-refresh"
            onClick={() => void usageQuery.refetch()}
          >
            {usageQuery.isFetching ? (
              <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
            ) : (
              <RefreshCw />
            )}
            Refresh
          </Button>
        }
      />
    </SettingsGroup>
  )
}

/**
 * What the CLI recorded about its own usage, in the words the status bar and the usage panel
 * use: its limit windows, or its token count, or the reason there is no reading.
 */
function UsageReading(props: {
  readonly usage: ProviderUsage | null
  readonly loading: boolean
  readonly error: string | null
}): ReactNode {
  const now = useSampledNow()
  const { usage } = props
  if (usage === null) {
    if (props.loading) return 'Reading…'
    return props.error ?? 'Usage is read from this computer, in the desktop app.'
  }
  if (usage.state !== 'ready' || usage.credits) return usageReason(usage)
  const windows = usageWindowReadings(usage, now)
  const tokens = windows.length === 0 ? tokenReading(usage, now) : null
  if (windows.length === 0 && tokens === null) return usageReason(usage)
  return (
    <div className="flex flex-col gap-0.5" data-testid="settings-provider-usage-reading">
      {windows.map((window) => (
        <UsageWindowLine key={window.key} window={window} now={now} />
      ))}
      {tokens === null ? null : (
        <span>
          <span className="font-medium text-foreground tabular-nums">{tokens.value}</span> tokens{' '}
          {tokens.qualifier}
        </span>
      )}
      {usage.capturedAt === null ? null : (
        <span className="text-ui-xs">
          Recorded by the CLI{' '}
          {relativeTimeInSentence(formatRelativeTimestamp(usage.capturedAt, now))}
        </span>
      )}
    </div>
  )
}

function UsageWindowLine(props: {
  readonly window: UsageWindowReading
  readonly now: number
}): ReactNode {
  const { window, now } = props
  return (
    <span className="tabular-nums">
      {window.label} ·{' '}
      {window.rolledOver && window.resetsAt !== null ? (
        `reset ${resetAgo(window.resetsAt, now)}`
      ) : (
        <>
          <span
            className={cn('font-medium', rateLimitWindowSeverityTextClassName(window.severity))}
          >
            {windowPercentText(window.usedPercent, 'used')}
          </span>
          {window.resetsAt === null
            ? null
            : ` · resets in ${formatResetCountdown(window.resetsAt, now)}`}
        </>
      )}
    </span>
  )
}
