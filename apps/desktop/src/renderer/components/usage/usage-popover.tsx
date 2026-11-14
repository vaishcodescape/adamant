import { useEffect, useId, useState, type ReactNode } from 'react'
import { Eye, EyeOff, Gauge, RefreshCw } from 'lucide-react'
import {
  type ProviderActivity,
  type ProviderDailyUsage,
  type ProviderModelUsage,
  type ProviderUsage,
} from '@adamant/desktop-contract'
import { useColumnOverlayPlacement } from '@/components/layout/column-edge-context'
import { ProviderIcon } from '@/components/providers/provider-icon'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { WorkingShimmerText } from '@/components/ui/working-shimmer-text'
import { useProviderUsageQuery, useRefreshProviderUsage } from '@/hooks/api/use-provider-usage'
import { registerDynamicActionHandler } from '@/lib/keybindings/dispatch'
import { isProviderEnabled } from '@/lib/providers/provider-enablement'
import { PROVIDER_META } from '@/lib/providers/provider-meta'
import { formatTokens } from '@/lib/rate-limits/format-tokens'
import { windowPercentText } from '@/lib/rate-limits/status-bar-window-text'
import {
  formatUsageDay,
  formatUsageDayLong,
  latestUsageDay,
  modelTotalTokens,
  relativeTimeInSentence,
  resetAgo,
  usageDayTooltip,
  usageDayWord,
  usageReason,
  usageStateWord,
  usageWindowReadings,
  type UsageWindowReading,
} from '@/lib/rate-limits/usage-reading'
import {
  rateLimitWindowFillPercent,
  rateLimitWindowSeverityBarClassName,
} from '@/lib/rate-limits/window-severity'
import {
  formatResetCountdown,
  formatResetDateTime,
  isFarReset,
  useRelativeTimestamp,
  useSampledNow,
} from '@/lib/relative-time'
import { cn } from '@/lib/utils'
import { useTitleBarDragSuppression } from '@/stores/layout/title-bar-drag-store'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'
import { useUsagePopoverStore, useUsageStore, type UsageTab } from '@/stores/usage/usage-store'

const POPOVER_COLLISION_PADDING_PX = 12
const ANCHOR_ATTRIBUTE = 'data-usage-popover-anchor'
// Main answers from memory within a few seconds, so a refetch can settle inside one frame. The
// control holds its spinner this long, or a click would look like it did nothing.
const REFRESH_MIN_MS = 600

/**
 * The first mounted trigger that is on screen. A placement can stay mounted while its strip is
 * hidden, and a popover anchored to a trigger with no box opens in the window's corner.
 */
function onScreenAnchor(anchors: readonly string[]): string | null {
  const drawn = new Set<string>()
  for (const element of document.querySelectorAll(`[${ANCHOR_ATTRIBUTE}]`)) {
    const id = element.getAttribute(ANCHOR_ATTRIBUTE)
    if (id !== null && element.getClientRects().length > 0) drawn.add(id)
  }
  return anchors.find((id) => drawn.has(id)) ?? anchors[0] ?? null
}

function toggleUsagePopover(): void {
  useUsagePopoverStore.getState().toggle(onScreenAnchor)
}

// The dispatch registry holds one handler per action and a later registration replaces an
// earlier one, so two mounted triggers registering separately would leave the action dead once
// either unmounted. They share one registration, held for as long as any of them is mounted.
let shortcutHolders = 0
let releaseShortcut: (() => void) | null = null

function holdUsageShortcut(): () => void {
  shortcutHolders += 1
  releaseShortcut ??= registerDynamicActionHandler('app.rate-limits.open', toggleUsagePopover)
  return () => {
    shortcutHolders -= 1
    if (shortcutHolders > 0 || releaseShortcut === null) return
    releaseShortcut()
    releaseShortcut = null
  }
}

/**
 * The usage panel, opened from the trigger passed as `children` (it must be one element that
 * takes a ref and `onClick`, as `PopoverTrigger asChild` requires).
 *
 * Open state lives in the store rather than here, because the keybinding has to open the panel
 * from outside this tree, and because more than one placement can mount a trigger at once: the
 * store names the one trigger whose panel is showing, so they never all open together.
 *
 * The body is a child of `PopoverContent`, so it mounts only while the panel is open.
 */
export function UsagePopover(props: {
  readonly children: ReactNode
  readonly side: 'top' | 'bottom'
}): ReactNode {
  const anchorId = useId()
  const open = useUsagePopoverStore((state) => state.openAnchor === anchorId)
  const setOpen = useUsagePopoverStore((state) => state.setOpen)
  const registerAnchor = useUsagePopoverStore((state) => state.registerAnchor)
  const unregisterAnchor = useUsagePopoverStore((state) => state.unregisterAnchor)
  const placement = useColumnOverlayPlacement('foot')
  useEffect(() => {
    registerAnchor(anchorId)
    const release = holdUsageShortcut()
    return () => {
      release()
      unregisterAnchor(anchorId)
    }
  }, [anchorId, registerAnchor, unregisterAnchor])
  // Keyed per trigger: a shared key would let a closed trigger's unmount lift the suppression
  // an open one is relying on.
  useTitleBarDragSuppression(`usage-popover:${anchorId}`, open)
  return (
    <Popover open={open} onOpenChange={(next) => setOpen(anchorId, next)}>
      <PopoverTrigger asChild {...{ [ANCHOR_ATTRIBUTE]: anchorId }}>
        {props.children}
      </PopoverTrigger>
      <PopoverContent
        side={placement?.side ?? props.side}
        // The status bar opens upward from a trigger at the strip's left end; the header hangs
        // the panel below a glyph at its right end.
        align={placement?.align ?? (props.side === 'top' ? 'start' : 'end')}
        sideOffset={8}
        collisionPadding={POPOVER_COLLISION_PADDING_PX}
        role="dialog"
        aria-label="Usage"
        layout="panel"
        data-testid="usage-popover"
        className="h-112 w-[min(92vw,34rem)] max-w-(--radix-popover-content-available-width)"
        // Radix focuses the first focusable child on open, which is the Overview rail tab, and
        // its tooltip opens on focus and then never gets the blur that would close it.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <UsagePopoverBody onClose={() => setOpen(anchorId, false)} />
      </PopoverContent>
    </Popover>
  )
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function UsagePopoverBody(props: { readonly onClose: () => void }): ReactNode {
  const query = useProviderUsageQuery()
  const now = useSampledNow()
  const activeTab = useUsageStore((state) => state.activeTab)
  const setActiveTab = useUsageStore((state) => state.setActiveTab)
  const [refreshing, setRefreshing] = useState(false)
  const refetch = useRefreshProviderUsage()
  const refresh = (): void => {
    if (refreshing) return
    setRefreshing(true)
    void Promise.allSettled([refetch(), wait(REFRESH_MIN_MS)]).then(() => setRefreshing(false))
  }
  const openProviderSettings = (): void => {
    props.onClose()
    getSystemTabModalApi()?.openSettings({ section: 'providers', resetToGeneral: false, tab: null })
  }
  // The panel lists the providers the status bar can: one switched off in Settings is left out
  // of both, so its eye toggle is never offered for a reading that cannot be drawn.
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const usages = (query.data ?? []).filter((usage) =>
    isProviderEnabled(usage.id, disabledProviderIds),
  )
  // A provider that left the list (an older main, a narrower build) must not strand the panel
  // on a tab the rail no longer draws.
  const selected = usages.find((usage) => usage.id === activeTab) ?? null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {usages.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-y-auto p-4">
          {query.isPending ? (
            <UsageDetailSkeleton />
          ) : (
            <UsageZeroState failed={query.isError} onOpenSettings={openProviderSettings} />
          )}
        </div>
      ) : (
        // `minmax(0,1fr)` pins the row to the panel's height; each column scrolls on its own.
        <div
          data-testid="usage-popover-panes"
          className="grid min-h-0 flex-1 grid-cols-[3rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]"
        >
          <UsageRail
            usages={usages}
            now={now}
            activeTab={selected === null ? 'overview' : selected.id}
            onSelect={setActiveTab}
            refreshing={refreshing}
            onRefresh={refresh}
          />
          <div className="min-h-0 min-w-0 overflow-y-auto p-3">
            {selected === null ? (
              <UsageOverview usages={usages} now={now} refreshing={refreshing} />
            ) : (
              <UsageProviderBlock
                usage={selected}
                now={now}
                variant="detail"
                refreshing={refreshing}
                onRefresh={refresh}
              />
            )}
          </div>
        </div>
      )}
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 px-3 py-2">
        <p className="min-w-0 text-ui-xs text-muted-foreground">
          Live limits come from each CLI's own usage command; the rest is what it recorded on this
          computer. No credentials are read.
        </p>
        {usages.length === 0 ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            data-testid="usage-popover-provider-settings"
            onClick={openProviderSettings}
          >
            Provider settings
          </Button>
        )}
      </div>
    </div>
  )
}

/**
 * The left rail: an Overview tab, one tab per provider, then the refresh control pinned to the
 * bottom. The refresh is a sibling of the tablist, not a tab inside it, so only real tabs live
 * under `role="tablist"`.
 */
function UsageRail(props: {
  readonly usages: readonly ProviderUsage[]
  readonly now: number
  readonly activeTab: UsageTab
  readonly onSelect: (tab: UsageTab) => void
  readonly refreshing: boolean
  readonly onRefresh: () => void
}): ReactNode {
  return (
    <div className="flex min-h-0 flex-col items-center border-r bg-foreground/3 p-1.5">
      <div
        role="tablist"
        aria-label="Usage providers"
        aria-orientation="vertical"
        className="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto"
      >
        <RailTab
          tab="overview"
          label="Overview"
          selected={props.activeTab === 'overview'}
          onSelect={props.onSelect}
          limited={false}
          icon={<Gauge className="size-4" />}
        />
        <div aria-hidden className="my-0.5 h-px w-5 bg-border" />
        {props.usages.map((usage) => (
          <RailTab
            key={usage.id}
            tab={usage.id}
            label={PROVIDER_META[usage.id].label}
            selected={props.activeTab === usage.id}
            onSelect={props.onSelect}
            limited={usageWindowReadings(usage, props.now).some(
              (window) => window.severity === 'limited',
            )}
            icon={
              <ProviderIcon
                providerId={usage.id}
                className={cn('size-4', usage.state !== 'ready' && 'opacity-50')}
              />
            }
          />
        ))}
      </div>
      <RefreshButton
        label="Refresh usage"
        refreshing={props.refreshing}
        onRefresh={props.onRefresh}
        className="size-8 rounded-lg"
      />
    </div>
  )
}

function RailTab(props: {
  readonly tab: UsageTab
  readonly label: string
  readonly selected: boolean
  readonly onSelect: (tab: UsageTab) => void
  /** The provider has a window at its limit: a small destructive dot. */
  readonly limited: boolean
  readonly icon: ReactNode
}): ReactNode {
  return (
    <TooltipWrapper label={props.label} side="right" sideOffset={6} align={undefined}>
      <button
        type="button"
        role="tab"
        aria-selected={props.selected}
        aria-label={props.limited ? `${props.label}, limit reached` : props.label}
        data-testid={`usage-rail-tab-${props.tab}`}
        onClick={() => props.onSelect(props.tab)}
        // Not a plain `bg-accent` fill: the rail is itself washed `bg-foreground/3`, and a dark
        // preset's accent is that same small lift, so the selected tab painted at 1:1 with it.
        // A brand icon ignores text colour too, so the ring is the only cue a provider tab has.
        className={cn(
          'relative flex size-8 shrink-0 items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
          props.selected
            ? 'bg-primary/10 text-foreground shadow-sm ring-1 ring-primary/25 hover:bg-primary/15'
            : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
        )}
      >
        {props.icon}
        {props.limited ? (
          <span
            aria-hidden
            data-testid="usage-rail-limited-dot"
            className="absolute top-1 right-1 size-1.5 rounded-full bg-destructive"
          />
        ) : null}
      </button>
    </TooltipWrapper>
  )
}

/**
 * The Overview tab: every provider's condensed block, in rail order. Models and the daily chart
 * are single-provider detail; here a provider is its windows or its latest token counts.
 */
function UsageOverview(props: {
  readonly usages: readonly ProviderUsage[]
  readonly now: number
  readonly refreshing: boolean
}): ReactNode {
  return (
    <div className="flex min-h-full flex-col gap-3" data-testid="usage-overview">
      {props.usages.map((usage) => (
        <UsageProviderBlock
          key={usage.id}
          usage={usage}
          now={props.now}
          variant="overview"
          refreshing={props.refreshing}
          onRefresh={null}
        />
      ))}
    </div>
  )
}

/**
 * One provider's card. The single-provider tab (`detail`) and each Overview entry (`overview`)
 * draw windows the same way and differ only in how much follows them.
 */
function UsageProviderBlock(props: {
  readonly usage: ProviderUsage
  readonly now: number
  readonly variant: 'detail' | 'overview'
  readonly refreshing: boolean
  /** Null in Overview, where the rail's refresh is the only one. */
  readonly onRefresh: (() => void) | null
}): ReactNode {
  const { usage, now, variant } = props
  const meta = PROVIDER_META[usage.id]
  const hidden = useUsageStore((state) => state.hiddenProviderIds.includes(usage.id))
  const setProviderHidden = useUsageStore((state) => state.setProviderHidden)
  return (
    <div
      data-testid={`usage-provider-block-${usage.id}`}
      data-state={usage.state}
      className="flex flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-2"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <ProviderIcon providerId={usage.id} className="size-4" />
          <span className="text-ui-sm font-medium text-foreground">{meta.label}</span>
          {usage.plan === null ? null : (
            <span
              data-testid={`usage-plan-${usage.id}`}
              className="rounded border border-border/60 px-1 text-ui-xs text-muted-foreground"
            >
              {usage.plan}
            </span>
          )}
          <span className="text-ui-xs text-muted-foreground">{usageStateWord(usage)}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {/* Overview says it once, on the rail's refresh; three shimmering labels is noise. */}
          <UpdatedLabel
            capturedAt={usage.capturedAt}
            refreshing={variant === 'detail' && props.refreshing}
          />
          {variant === 'detail' ? (
            <StatusBarEyeToggle
              name={meta.label}
              shown={!hidden}
              onSetShown={(shown) => setProviderHidden(usage.id, !shown)}
            />
          ) : null}
          {props.onRefresh === null ? null : (
            <RefreshButton
              label={`Refresh ${meta.label}`}
              refreshing={props.refreshing}
              onRefresh={props.onRefresh}
              className="size-6 rounded-md"
            />
          )}
        </div>
      </div>
      <UsageProviderBody usage={usage} now={now} variant={variant} />
    </div>
  )
}

function UsageProviderBody(props: {
  readonly usage: ProviderUsage
  readonly now: number
  readonly variant: 'detail' | 'overview'
}): ReactNode {
  const { usage, now, variant } = props
  const windows = usageWindowReadings(usage, now)
  const hasTokens = usage.models.length > 0 || usage.daily.length > 0
  const activity = usage.activity
  if (usage.state !== 'ready' || (windows.length === 0 && !hasTokens && activity === null)) {
    return (
      <p
        className={cn('text-muted-foreground', variant === 'detail' ? 'text-ui-sm' : 'text-ui-xs')}
      >
        {usageReason(usage)}
      </p>
    )
  }
  const groups: ReadonlyArray<{ readonly key: string; readonly node: ReactNode }> = [
    {
      key: 'windows',
      node:
        windows.length === 0 ? null : (
          <div className="flex flex-col gap-3">
            {windows.map((window) => (
              <UsageWindowRow key={window.key} window={window} now={now} />
            ))}
          </div>
        ),
    },
    {
      key: 'tokens',
      node:
        variant === 'overview' && hasTokens ? <UsageTokenSummary usage={usage} now={now} /> : null,
    },
    {
      key: 'models',
      node:
        variant === 'detail' && usage.models.length > 0 ? (
          <UsageModelsTable models={usage.models} />
        ) : null,
    },
    {
      key: 'daily',
      node:
        variant === 'detail' && usage.daily.length > 0 ? (
          <UsageDailyBars
            days={usage.daily.map((day) => ({ date: day.date, value: day.tokens }))}
            unit="tokens"
            describe={(index) => {
              const day = usage.daily[index]
              return day === undefined ? '' : usageDayTooltip(day)
            }}
            now={now}
          />
        ) : null,
    },
    {
      key: 'activity',
      node:
        activity === null ? null : variant === 'overview' ? (
          <UsageActivitySummary activity={activity} now={now} />
        ) : (
          <UsageActivityDetail activity={activity} now={now} />
        ),
    },
  ]
  const rendered = groups.filter((group) => group.node !== null)
  return (
    // A hairline between consecutive groups that actually render, never before the first.
    <div className="flex flex-col gap-3">
      {rendered.map((group, index) => (
        <div key={group.key} className="flex flex-col gap-3">
          {index > 0 ? <div aria-hidden className="h-px bg-border/70" /> : null}
          {group.node}
        </div>
      ))}
    </div>
  )
}

/**
 * One limit window: its name, `47% used · Resets in 4h 7m`, and a meter in the severity colour.
 *
 * The track is `bg-foreground/15`, not `bg-muted`: several dark presets set `--muted` equal to
 * `--popover`, so a muted track disappears on this surface at 0% fill.
 */
function UsageWindowRow(props: {
  readonly window: UsageWindowReading
  readonly now: number
}): ReactNode {
  const { window, now } = props
  return (
    <div className="flex flex-col gap-1.5" data-testid={`usage-window-${window.key}`}>
      <div className="flex items-center justify-between gap-3 text-ui-sm">
        <span className="text-foreground">{window.label}</span>
        <span className="flex items-center gap-1 text-ui-xs text-muted-foreground/70">
          {window.rolledOver && window.resetsAt !== null ? (
            <span>Reset {resetAgo(window.resetsAt, now)}</span>
          ) : (
            <>
              <span>{windowPercentText(window.usedPercent, 'used')}</span>
              {window.resetsAt === null ? null : (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{resetLine(window.resetsAt, now)}</span>
                </>
              )}
            </>
          )}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/15">
        <div
          className={cn(
            'h-full rounded-full transition-all',
            rateLimitWindowSeverityBarClassName(window.severity),
          )}
          style={{ width: `${rateLimitWindowFillPercent(window.usedPercent)}%` }}
        />
      </div>
    </div>
  )
}

/**
 * A countdown for a near reset (`Resets in 4h 7m`) and a weekday and time for one a day or
 * more away, where `Resets in 3d` is too coarse to act on.
 */
function resetLine(resetsAt: number, now: number): string {
  return isFarReset(resetsAt, now)
    ? `Resets ${formatResetDateTime(resetsAt)}`
    : `Resets in ${formatResetCountdown(resetsAt, now)}`
}

function capitalised(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

function dailyTotal(daily: readonly ProviderDailyUsage[]): number {
  return daily.reduce((sum, day) => sum + day.tokens, 0)
}

/** `Last 14 days` when the days end today, else `14 days to Oct 21`. */
function dailySpanLabel(daily: readonly { readonly date: string }[], now: number): string {
  const latest = daily.at(-1)
  if (latest === undefined || usageDayWord(latest.date, now) === 'today') {
    return `Last ${daily.length} days`
  }
  return `${daily.length} days to ${formatUsageDay(latest.date)}`
}

/** A neutral labeled number: no bar and no severity, for a count that has no limit. */
function UsageNumberRow(props: { readonly label: string; readonly value: string }): ReactNode {
  return (
    <div className="flex items-center justify-between gap-3 text-ui-sm">
      <span className="text-muted-foreground">{props.label}</span>
      <span className="font-mono text-ui-xs text-foreground">{props.value}</span>
    </div>
  )
}

/** Overview's reading for a provider that counts tokens instead of reporting limit windows. */
function UsageTokenSummary(props: {
  readonly usage: ProviderUsage
  readonly now: number
}): ReactNode {
  const { usage, now } = props
  const latest = latestUsageDay(usage.daily)
  const allTime = usage.models.reduce((sum, model) => sum + modelTotalTokens(model), 0)
  return (
    <div className="flex flex-col gap-1.5">
      {latest === null ? null : (
        <>
          <UsageNumberRow
            label={capitalised(usageDayWord(latest.date, now))}
            value={`${formatTokens(latest.tokens)} tokens`}
          />
          <UsageNumberRow
            label={dailySpanLabel(usage.daily, now)}
            value={`${formatTokens(dailyTotal(usage.daily))} tokens`}
          />
        </>
      )}
      {usage.models.length === 0 ? null : (
        <UsageNumberRow label="All time" value={`${formatTokens(allTime)} tokens`} />
      )}
    </div>
  )
}

function UsageSectionHeading(props: {
  readonly label: string
  readonly detail: string
}): ReactNode {
  return (
    <div className="flex items-center justify-between gap-3 text-ui-sm">
      <span className="text-foreground">{props.label}</span>
      <span className="text-ui-xs text-muted-foreground/70">{props.detail}</span>
    </div>
  )
}

const MODEL_COLUMNS = ['Input', 'Output', 'Cache read', 'Cache write', 'Total'] as const

/** Per-model token totals, largest first. A table, because these are compared down a column. */
function UsageModelsTable(props: { readonly models: readonly ProviderModelUsage[] }): ReactNode {
  return (
    <div className="flex flex-col gap-1.5" data-testid="usage-models">
      <UsageSectionHeading label="Models" detail="All time" />
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-ui-xs tabular-nums">
          <thead>
            <tr className="text-muted-foreground/70">
              <th scope="col" className="pb-1 text-left font-normal">
                Model
              </th>
              {MODEL_COLUMNS.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className="pb-1 pl-3 text-right font-normal whitespace-nowrap"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.models.map((model) => (
              <tr key={model.model}>
                {/* `max-w-0 w-full` hands the name whatever the number columns leave, and
                    lets it truncate there instead of pushing them off the table. */}
                <th scope="row" className="w-full max-w-0 py-0.5 text-left font-normal">
                  <TooltipWrapper label={model.model} side="top" sideOffset={4} align="start">
                    <span className="block truncate text-foreground">{model.model}</span>
                  </TooltipWrapper>
                </th>
                {[
                  model.inputTokens,
                  model.outputTokens,
                  model.cacheReadTokens,
                  model.cacheWriteTokens,
                ].map((tokens, index) => (
                  <td
                    key={MODEL_COLUMNS[index]}
                    className="py-0.5 pl-3 text-right text-muted-foreground"
                  >
                    {formatTokens(tokens)}
                  </td>
                ))}
                <td className="py-0.5 pl-3 text-right font-medium text-foreground">
                  {formatTokens(modelTotalTokens(model))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/**
 * The days the CLI counted, as one bar each, scaled to the busiest of them. Every day keeps a
 * faint full-height track, so an unused day is still a place to point at. `unit` names what the
 * values count, for the heading and the chart's name.
 */
function UsageDailyBars(props: {
  readonly days: ReadonlyArray<{ readonly date: string; readonly value: number }>
  readonly unit: string
  readonly describe: (index: number) => string
  readonly now: number
}): ReactNode {
  const { days, now } = props
  const first = days[0]
  const last = days.at(-1)
  if (first === undefined || last === undefined) return null
  const peak = Math.max(...days.map((day) => day.value))
  const total = `${formatTokens(days.reduce((sum, day) => sum + day.value, 0))} ${props.unit}`
  return (
    <div className="flex flex-col gap-1.5" data-testid="usage-daily">
      <UsageSectionHeading label={dailySpanLabel(days, now)} detail={total} />
      <div
        role="img"
        aria-label={`${capitalised(props.unit)} per day from ${formatUsageDay(first.date)} to ${formatUsageDay(last.date)}: ${total}.`}
        className="flex h-14 items-stretch gap-1"
      >
        {days.map((day, index) => (
          <TooltipWrapper
            key={day.date}
            label={props.describe(index)}
            side="top"
            sideOffset={4}
            align={undefined}
          >
            <span
              data-testid="usage-daily-bar"
              className="flex min-w-0 flex-1 items-end overflow-hidden rounded-xs bg-foreground/5"
            >
              <span
                className={cn('w-full rounded-xs bg-info', day.value > 0 && 'min-h-0.5')}
                style={{ height: `${peak > 0 ? (day.value / peak) * 100 : 0}%` }}
              />
            </span>
          </TooltipWrapper>
        ))}
      </div>
      <div className="flex items-center justify-between text-ui-xs text-muted-foreground/70">
        <span>{formatUsageDay(first.date)}</span>
        <span>{capitalised(usageDayWord(last.date, now))}</span>
      </div>
    </div>
  )
}

/** `1.2K AI lines`, the unit Cursor's reading counts in. */
function aiLines(lines: number): string {
  return `${formatTokens(lines)} AI ${lines === 1 ? 'line' : 'lines'}`
}

/** `61% of the last 40 commits`: how much of what was committed AI wrote. */
function commitShareText(share: NonNullable<ProviderActivity['commitShare']>): string {
  return `${share.percent}% of the last ${share.commits} ${share.commits === 1 ? 'commit' : 'commits'}`
}

/** Overview's reading for an editor that counts AI-written lines (Cursor). */
function UsageActivitySummary(props: {
  readonly activity: ProviderActivity
  readonly now: number
}): ReactNode {
  const { activity, now } = props
  const today = activity.daily.at(-1)
  const total = activity.daily.reduce((sum, day) => sum + day.lines, 0)
  return (
    <div className="flex flex-col gap-1.5">
      {today === undefined ? null : (
        <UsageNumberRow
          label={capitalised(usageDayWord(today.date, now))}
          value={aiLines(today.lines)}
        />
      )}
      <UsageNumberRow label={dailySpanLabel(activity.daily, now)} value={aiLines(total)} />
      {activity.commitShare === null ? null : (
        <UsageNumberRow label="AI-written" value={commitShareText(activity.commitShare)} />
      )}
    </div>
  )
}

/**
 * Cursor in full: lines by model over the last month, lines per day, and the AI share of the
 * commits it scored. Lines, because Cursor keeps its token and request counts on its servers.
 */
function UsageActivityDetail(props: {
  readonly activity: ProviderActivity
  readonly now: number
}): ReactNode {
  const { activity, now } = props
  return (
    <div className="flex flex-col gap-3" data-testid="usage-activity">
      {activity.commitShare === null ? null : (
        <UsageNumberRow
          label="AI-written share of commits"
          value={commitShareText(activity.commitShare)}
        />
      )}
      <div className="flex flex-col gap-1.5" data-testid="usage-activity-models">
        <UsageSectionHeading label="Models" detail="Last 30 days" />
        <table className="w-full border-separate border-spacing-0 text-ui-xs tabular-nums">
          <thead>
            <tr className="text-muted-foreground/70">
              <th scope="col" className="pb-1 text-left font-normal">
                Model
              </th>
              <th scope="col" className="pb-1 pl-3 text-right font-normal whitespace-nowrap">
                AI lines
              </th>
            </tr>
          </thead>
          <tbody>
            {activity.models.map((model) => (
              <tr key={model.model}>
                <th scope="row" className="w-full max-w-0 py-0.5 text-left font-normal">
                  <span className="block truncate text-foreground">{model.model}</span>
                </th>
                <td className="py-0.5 pl-3 text-right font-medium text-foreground">
                  {formatTokens(model.lines)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div aria-hidden className="h-px bg-border/70" />
      <UsageDailyBars
        days={activity.daily.map((day) => ({ date: day.date, value: day.lines }))}
        unit="AI lines"
        describe={(index) => {
          const day = activity.daily[index]
          return day === undefined ? '' : `${formatUsageDayLong(day.date)} · ${aiLines(day.lines)}`
        }}
        now={now}
      />
    </div>
  )
}

/**
 * When the CLI wrote the reading, not when Adamant last asked: a reading re-read a second ago
 * can still be a day old, and the age of the numbers is the one a reader acts on.
 */
function UpdatedLabel(props: {
  readonly capturedAt: number | null
  readonly refreshing: boolean
}): ReactNode {
  if (props.refreshing) {
    return (
      <span className="inline-flex items-baseline gap-1 text-ui-xs text-muted-foreground">
        <WorkingShimmerText className="text-ui-xs">Refreshing</WorkingShimmerText>
        <AgentSpinningDots className={undefined} testId="usage-refreshing-dots" variant="typing" />
      </span>
    )
  }
  if (props.capturedAt === null) return null
  return <UpdatedAgoText updatedAt={props.capturedAt} />
}

/** A leaf of its own, so the minute clock repaints these words and not the block around them. */
function UpdatedAgoText(props: { readonly updatedAt: number }): ReactNode {
  const ago = useRelativeTimestamp(props.updatedAt)
  return (
    <span className="text-ui-xs whitespace-nowrap text-muted-foreground">
      Updated {relativeTimeInSentence(ago)}
    </span>
  )
}

/**
 * The "show in status bar" control: `Eye` while the provider is on the strip, `EyeOff` when it
 * is hidden. Its accessible name is the action a press performs.
 */
function StatusBarEyeToggle(props: {
  readonly name: string
  readonly shown: boolean
  readonly onSetShown: (shown: boolean) => void
}): ReactNode {
  const Icon = props.shown ? Eye : EyeOff
  const label = props.shown
    ? `Hide ${props.name} from status bar`
    : `Show ${props.name} in status bar`
  return (
    <TooltipWrapper label={label} side="top" sideOffset={6} align={undefined}>
      {/* The trigger is the span, not the button: Radix describes its trigger by the open
          tooltip, and this tooltip is the button's own name, so a reader would hear the action
          twice. On the span the description is inert. */}
      <span className="inline-flex shrink-0">
        <button
          type="button"
          aria-label={label}
          aria-pressed={props.shown}
          data-testid="usage-status-bar-eye"
          onClick={() => props.onSetShown(!props.shown)}
          className={cn(
            'inline-flex size-6 shrink-0 items-center justify-center rounded-md outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
            props.shown ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          <Icon className="size-4" aria-hidden />
        </button>
      </span>
    </TooltipWrapper>
  )
}

/** Re-reads the usage. Disabled, with the app's one spinner in the icon's place, while it runs. */
function RefreshButton(props: {
  readonly label: string
  readonly refreshing: boolean
  readonly onRefresh: () => void
  readonly className: string
}): ReactNode {
  return (
    <TooltipWrapper label={props.label} side="top" sideOffset={undefined} align={undefined}>
      <span className="inline-flex shrink-0">
        <button
          type="button"
          aria-label={props.label}
          data-testid="usage-refresh"
          onClick={props.onRefresh}
          disabled={props.refreshing}
          className={cn(
            'flex shrink-0 items-center justify-center text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted-foreground',
            props.className,
          )}
        >
          {props.refreshing ? (
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden />
          )}
        </button>
      </span>
    </TooltipWrapper>
  )
}

/** Before the first answer: bars previewing the window layout, not a spinner over the panel. */
function UsageDetailSkeleton(): ReactNode {
  return (
    <div className="flex w-full flex-col gap-3" data-testid="usage-detail-skeleton">
      {[0, 1].map((row) => (
        <div key={row} className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-3 w-10" />
          </div>
          <Skeleton className="h-1.5 w-full rounded-full" />
        </div>
      ))}
    </div>
  )
}

/**
 * No provider to show: no rail and no tabs. This is the plain-browser preview, where there is
 * no main process to read the files, or a read that failed outright.
 */
function UsageZeroState(props: {
  readonly failed: boolean
  readonly onOpenSettings: () => void
}): ReactNode {
  return (
    <div className="flex h-full flex-col items-start gap-3" data-testid="usage-zero-state">
      <p className="text-ui-sm text-muted-foreground">
        {props.failed
          ? 'Usage could not be read just now.'
          : 'Usage is read from this computer by the desktop app. There is nothing to show here.'}
      </p>
      <button
        type="button"
        onClick={props.onOpenSettings}
        className="inline-flex items-center gap-1.5 rounded-md bg-foreground/5 px-2.5 py-1.5 text-ui-xs font-medium text-foreground outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        Open provider settings
      </button>
    </div>
  )
}
