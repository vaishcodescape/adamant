import { Fragment, type ComponentProps, type MouseEvent, type ReactNode } from 'react'
import { Gauge } from 'lucide-react'
import { PROVIDER_IDS, type ProviderId, type ProviderUsage } from '@adamant/desktop-contract'
import { useColumnOverlayPlacement } from '@/components/layout/column-edge-context'
import { StatusBarMiniBar } from '@/components/layout/status-bar/status-bar-mini-bar'
import { STATUS_BAR_MENU_EXEMPT_ATTRIBUTE } from '@/components/layout/status-bar/status-bar-visibility-menu'
import { ProviderIcon } from '@/components/providers/provider-icon'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { UsagePopover } from '@/components/usage/usage-popover'
import { useProviderUsageQuery } from '@/hooks/api/use-provider-usage'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { isProviderEnabled } from '@/lib/providers/provider-enablement'
import { PROVIDER_META } from '@/lib/providers/provider-meta'
import { windowPercentValueText } from '@/lib/rate-limits/status-bar-window-text'
import {
  shownUsages,
  usageSegmentTooltip,
  usageTriggerName,
  usageWindowReadings,
  worstSeverity,
  type UsageWindowReading,
} from '@/lib/rate-limits/usage-reading'
import {
  rateLimitWindowFillPercent,
  rateLimitWindowSeverityBarClassName,
  rateLimitWindowSeverityTextClassName,
  RUNNING_LOW_TEXT_CLASS_NAME,
} from '@/lib/rate-limits/window-severity'
import { formatResetCountdown, useSampledNow } from '@/lib/relative-time'
import { UNAVAILABLE_DASH } from '@/lib/resources/memory-metric'
import { cn } from '@/lib/utils'
import { useBindingForAction } from '@/stores/settings/keybinding-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'
import { useUsagePopoverStore, useUsageStore } from '@/stores/usage/usage-store'

/** Where the reading is drawn. Only the status bar has the room for a reading per provider. */
export type UsagePlacement = 'status-bar' | 'top-strip' | 'side-strip' | 'side-strip-collapsed'

const PROVIDER_ID_ATTRIBUTE = 'data-provider-id'

// A colour crossfade at the arrival's 140ms reads as a flicker rather than as a change.
const SEVERITY_TRANSITION_CLASS_NAME = 'transition-colors duration-200 ease-out'

/**
 * The model usage reading and the trigger for the usage panel, self-contained: it fetches the
 * reading, draws the form its placement has room for, and renders its own `UsagePopover`.
 *
 * In the status bar it is one segment per provider the user has not hidden. Everywhere else it
 * is the compact glyph: a gauge tinted by the tightest window, and that window's bars.
 */
export function StatusBarUsageCluster(props: { readonly placement: UsagePlacement }): ReactNode {
  const query = useProviderUsageQuery()
  const hiddenProviderIds = useUsageStore((state) => state.hiddenProviderIds)
  // A provider switched off in Settings has no reading here at all, whatever its eye toggle
  // says; the toggle is remembered for when it is switched back on.
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const usages = (query.data ?? []).filter((usage) =>
    isProviderEnabled(usage.id, disabledProviderIds),
  )
  const shown = shownUsages(usages, hiddenProviderIds)
  if (props.placement === 'status-bar') {
    return (
      <UsagePopover side="top">
        <StatusBarUsageTrigger shown={shown} hiddenAll={usages.length > 0 && shown.length === 0} />
      </UsagePopover>
    )
  }
  return <CompactUsageButton placement={props.placement} shown={shown} />
}

/**
 * The usage panel's trigger, wearing the readings.
 *
 * The segments inside are spans, not controls: a button nested in this one would be invalid
 * markup and a second opener. A click that lands ON a segment also selects that provider's
 * tab, so the panel opens on the provider that was pointed at; a click beside the segments, or
 * the keyboard, opens it where it was.
 *
 * The rest of the props are whatever `PopoverTrigger asChild` hands down (its click handler, its
 * ref, the expanded state), and they belong on the button.
 */
function StatusBarUsageTrigger(
  props: {
    readonly shown: readonly ProviderUsage[]
    /** There are providers, and every one of them is hidden from the bar. */
    readonly hiddenAll: boolean
  } & Omit<ComponentProps<'button'>, 'children' | 'type'>,
): ReactNode {
  const { shown, hiddenAll, className, onClick, ...rest } = props
  const now = useSampledNow()
  const setActiveTab = useUsageStore((state) => state.setActiveTab)
  // The panel opens upward from this button, which is where a segment's tooltip opens too. While
  // the panel is up it says everything the tooltips do, so they stand down instead of landing
  // on top of it.
  const panelOpen = useUsagePopoverStore((state) => state.openAnchor !== null)
  return (
    <button
      {...rest}
      type="button"
      // `aria-label` overrides everything inside the button, so the readings are in the name.
      aria-label={usageTriggerName(shown, now)}
      data-testid="status-bar-usage-trigger"
      // The bar's own right-click menu stands down over a control that is itself a way into
      // the surface that menu summarises.
      {...{ [STATUS_BAR_MENU_EXEMPT_ATTRIBUTE]: '' }}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        const providerId = providerAtClick(event.target)
        if (providerId !== null) setActiveTab(providerId)
        onClick?.(event)
      }}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-2 px-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        className,
      )}
    >
      {shown.length === 0 ? (
        <>
          <Gauge className="size-3" aria-hidden />
          <span className="whitespace-nowrap">{hiddenAll ? 'Usage hidden' : 'Usage'}</span>
        </>
      ) : (
        shown.map((usage) => (
          <StatusBarProviderSegment key={usage.id} usage={usage} now={now} quiet={panelOpen} />
        ))
      )}
    </button>
  )
}

/** The provider segment a click on the trigger landed in, read from the segment's own naming. */
function providerAtClick(target: EventTarget): ProviderId | null {
  if (!(target instanceof Element)) return null
  const named = target.closest(`[${PROVIDER_ID_ATTRIBUTE}]`)?.getAttribute(PROVIDER_ID_ATTRIBUTE)
  return PROVIDER_IDS.find((id) => id === named) ?? null
}

/**
 * One provider's reading, in the form its severity earns:
 *
 * - **calm** (every window healthy): per window the 16px meter and the time until it resets,
 *   `[bar] 4h 7m · [bar] 4d`. The percentages are one hover away and in the panel.
 * - **expanded** (a window running low or at its limit): the segment grows where it stands, to
 *   the provider's name and per window a wider meter, the percentage in the severity colour and
 *   the reset time.
 * - **no limit windows**: the icon and a dash. Claude Code's token count and the reason a
 *   provider keeps nothing are in the tooltip and the panel; a count in the bar would read as a
 *   limit it is not.
 */
function StatusBarProviderSegment(props: {
  readonly usage: ProviderUsage
  readonly now: number
  /** No tooltip: the panel that says the same things is open. */
  readonly quiet: boolean
}): ReactNode {
  const { usage, now } = props
  const windows = usageWindowReadings(usage, now)
  const severity = worstSeverity(windows)
  const expanded = severity !== null && severity !== 'healthy'
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1"
      data-testid={`status-bar-usage-segment-${usage.id}`}
      {...{ [PROVIDER_ID_ATTRIBUTE]: usage.id }}
      data-state={usage.state}
    >
      {/* One tooltip over the whole segment, in one place for every shape. */}
      <TooltipWrapper
        label={props.quiet ? null : usageSegmentTooltip(usage, now)}
        side="top"
        sideOffset={6}
        align={undefined}
      >
        <span className="inline-flex items-center gap-1">
          <ProviderIcon providerId={usage.id} className="size-3" />
          {expanded ? (
            <span className="whitespace-nowrap text-foreground">
              {PROVIDER_META[usage.id].shortLabel}
            </span>
          ) : null}
          {windows.map((window, index) => (
            <Fragment key={window.key}>
              {index === 0 ? null : (
                <span aria-hidden className="text-muted-foreground/60">
                  ·
                </span>
              )}
              <StatusBarUsageWindow window={window} now={now} expanded={expanded} />
            </Fragment>
          ))}
          {windows.length === 0 ? (
            <span aria-hidden="true" data-testid="status-bar-usage-unavailable">
              {usage.credits
                ? usage.credits.remaining === null
                  ? '$' + usage.credits.used.toFixed(2) + ' used'
                  : '$' + usage.credits.remaining.toFixed(2) + ' left'
                : UNAVAILABLE_DASH}
            </span>
          ) : null}
        </span>
      </TooltipWrapper>
    </span>
  )
}

/**
 * One window: `[bar] 4h 7m` while the segment is calm, `[wider bar] 86% 2h 5m` once it is not,
 * and `[bar] Limit resets 3d` at the limit. The percentage is the only tinted span, and its
 * tone crossing a threshold is bridged rather than snapped.
 */
function StatusBarUsageWindow(props: {
  readonly window: UsageWindowReading
  readonly now: number
  readonly expanded: boolean
}): ReactNode {
  const { window, now, expanded } = props
  const limited = window.severity === 'limited'
  const countdown =
    !window.rolledOver && window.resetsAt !== null
      ? formatResetCountdown(window.resetsAt, now)
      : null
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap"
      data-testid={`status-bar-usage-window-${window.key}`}
    >
      <StatusBarMiniBar
        windowKey={window.key}
        size={expanded ? 'expanded' : 'calm'}
        usedPercent={window.usedPercent}
        severity={window.severity}
      />
      {expanded ? (
        <span
          className={cn(
            'font-medium',
            rateLimitWindowSeverityTextClassName(window.severity),
            SEVERITY_TRANSITION_CLASS_NAME,
          )}
        >
          {limited ? 'Limit' : windowPercentValueText(window.usedPercent, 'used')}
        </span>
      ) : null}
      {countdown === null ? null : <span>{limited ? `resets ${countdown}` : countdown}</span>}
    </span>
  )
}

/**
 * How the compact button draws at each placement: a ghost button like its neighbours in the top
 * strip, and an outlined full-width tile in the side strip, expanded or collapsed.
 */
function compactButtonLook(
  placement: Exclude<UsagePlacement, 'status-bar'>,
): Pick<ComponentProps<typeof Button>, 'variant' | 'size' | 'className'> {
  switch (placement) {
    case 'top-strip':
      return { variant: 'ghost', size: 'sm', className: undefined }
    case 'side-strip':
    case 'side-strip-collapsed':
      return { variant: 'outline', size: 'sm', className: 'w-full shadow-xs' }
  }
}

function CompactUsageButton(props: {
  readonly placement: Exclude<UsagePlacement, 'status-bar'>
  readonly shown: readonly ProviderUsage[]
}): ReactNode {
  const now = useSampledNow()
  const column = useColumnOverlayPlacement('foot')
  const chord = useBindingForAction('app.rate-limits.open')
  const below = props.placement === 'top-strip'
  return (
    <UsagePopover side={below ? 'bottom' : 'top'}>
      <TooltipWrapper
        label={chord === null ? 'Usage' : `Usage (${formatChordForDisplay(chord)})`}
        side={column?.side ?? (below ? 'bottom' : 'top')}
        sideOffset={6}
        align={column?.align}
      >
        <Button
          type="button"
          {...compactButtonLook(props.placement)}
          aria-label={usageTriggerName(props.shown, now)}
          data-testid="usage-compact-button"
          data-reading-placement={props.placement}
        >
          {/* The rail tile is 40px wide: the gauge and bars fit, a reset time does not. */}
          <UsageGlyph
            shown={props.shown}
            now={now}
            showReset={props.placement !== 'side-strip-collapsed'}
          />
        </Button>
      </TooltipWrapper>
    </UsagePopover>
  )
}

const GLYPH_BAR_COUNT = 2
const EMPTY_BAR_KEYS = ['primary', 'secondary'] as const
const GLYPH_TRACK_CLASS_NAME =
  'relative h-1 w-4 overflow-hidden rounded-xs bg-muted-foreground/35 dark:bg-muted-foreground/40'

/**
 * The usage glyph: the gauge, the bars of the two highest-used windows, and at a limit the
 * short time until it lifts. The gauge takes the tone of the tightest window across ALL shown
 * windows, so a limit past the first two bars still turns it.
 */
function UsageGlyph(props: {
  readonly shown: readonly ProviderUsage[]
  readonly now: number
  readonly showReset: boolean
}): ReactNode {
  const windows = props.shown.flatMap((usage) =>
    usageWindowReadings(usage, props.now).map((window) => ({
      ...window,
      barKey: `${usage.id}:${window.key}`,
    })),
  )
  const severity = worstSeverity(windows)
  const bars = [...windows].sort((a, b) => b.usedPercent - a.usedPercent).slice(0, GLYPH_BAR_COUNT)
  const resets = windows.flatMap((window) =>
    window.severity === 'limited' && window.resetsAt !== null ? [window.resetsAt] : [],
  )
  const limitedResetsAt = resets.length === 0 ? null : Math.min(...resets)
  return (
    <>
      <Gauge
        data-testid="usage-gauge-icon"
        data-severity={severity ?? 'none'}
        className={cn(
          'size-3.5',
          severity === 'running_low' && RUNNING_LOW_TEXT_CLASS_NAME,
          severity === 'limited' && 'text-destructive',
        )}
        aria-hidden
      />
      <span aria-hidden className="inline-flex flex-col items-start gap-[2.5px]">
        {bars.length === 0
          ? EMPTY_BAR_KEYS.map((key) => <span key={key} className={GLYPH_TRACK_CLASS_NAME} />)
          : bars.map((bar) => (
              <span key={bar.barKey} className={GLYPH_TRACK_CLASS_NAME}>
                <span
                  className={cn(
                    'absolute inset-y-0 left-0 rounded-xs',
                    rateLimitWindowSeverityBarClassName(bar.severity),
                  )}
                  style={{ width: `${rateLimitWindowFillPercent(bar.usedPercent)}%` }}
                />
              </span>
            ))}
      </span>
      {props.showReset && limitedResetsAt !== null ? (
        <span data-testid="usage-glyph-reset" className="text-ui-xs text-destructive">
          {/* `4h 15m` is `4h` here: the glyph has room for one unit. */}
          {formatResetCountdown(limitedResetsAt, props.now).split(' ')[0]}
        </span>
      ) : null}
    </>
  )
}
