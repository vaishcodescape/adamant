import { Fragment, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react'
import { Cpu } from 'lucide-react'
import { type ResourceUsage } from '@adamant/desktop-contract'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { RUNNING_LOW_TEXT_CLASS_NAME } from '@/lib/rate-limits/window-severity'
import {
  formatCpuPercent,
  formatMemoryBytes,
  formatProcessCount,
} from '@/lib/resources/format-resource-usage'
import { UNAVAILABLE_DASH } from '@/lib/resources/memory-metric'
import { cpuCoresLabel, cpuSharePercent, isCpuWarning } from '@/lib/resources/resource-processes'
import { cn } from '@/lib/utils'

export interface ResourceMetricView {
  readonly metric: 'cpu' | 'memory' | 'processes'
  /** Short column heading, sized for a 24px strip rather than the panel. */
  readonly label: string
  /** `null` while there is no reading: the app has not answered yet, or this is not the app. */
  readonly value: string | null
  /** The busy cores behind the CPU share, for the hover. */
  readonly detail: string | null
}

/** The three readings, in the order they are drawn. */
export function resourceMetricViews(
  usage: ResourceUsage | undefined,
): ReadonlyArray<ResourceMetricView> {
  const share = usage === undefined ? null : cpuSharePercent(usage.cpuPercent, usage.system)
  return [
    {
      metric: 'cpu',
      label: 'cpu',
      value: share === null ? null : formatCpuPercent(share),
      detail: usage === undefined ? null : cpuCoresLabel(usage.cpuPercent, usage.system),
    },
    {
      metric: 'memory',
      label: 'mem',
      value: usage === undefined ? null : formatMemoryBytes(usage.memoryBytes),
      detail: null,
    },
    {
      metric: 'processes',
      label: 'procs',
      value: usage === undefined ? null : formatProcessCount(usage.processCount),
      detail: null,
    },
  ]
}

/**
 * `label value` per metric, left to right, so the button's name matches the readout. An
 * `aria-label` replaces the button's contents in the accessible name, so the numbers have to be
 * in it: a bare "Resources" would hide every one of them.
 */
export function resourceSegmentLabel(views: ReadonlyArray<ResourceMetricView>): string {
  const readings = views
    .map(
      (view) =>
        `${view.label} ${view.value ?? 'unavailable'}${view.detail === null ? '' : ` (${view.detail})`}`,
    )
    .join(', ')
  return `Resources: ${readings}`
}

interface StatusBarResourceSegmentProps extends ComponentPropsWithoutRef<'button'> {
  readonly usage: ResourceUsage | undefined
  /** The CPU icon alone, as in the top strip; the numbers are one hover away. */
  readonly compact: boolean
  /** Radix injects this through `PopoverTrigger asChild`; it has to reach the real button. */
  readonly ref?: Ref<HTMLButtonElement>
}

/**
 * The strip's resource readout, and the resource monitor's trigger. Pinned at its natural width
 * (`shrink-0`): the usage cluster beside it is the box that gives way.
 */
export function StatusBarResourceSegment(props: StatusBarResourceSegmentProps): ReactNode {
  const { usage, compact, className, ref, ...buttonProps } = props
  const views = resourceMetricViews(usage)
  const share = usage === undefined ? null : cpuSharePercent(usage.cpuPercent, usage.system)
  const cpuWarning = isCpuWarning(share)
  const icon = <Cpu className="size-3 shrink-0" aria-hidden />
  return (
    <button
      ref={ref}
      type="button"
      aria-label={resourceSegmentLabel(views)}
      data-testid="status-bar-resource-segment"
      {...buttonProps}
      className={cn(
        'inline-flex h-6 max-w-full shrink-0 items-center gap-1.5 px-2 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground',
        'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        className,
      )}
    >
      {compact ? (
        <span
          className={cn('inline-flex items-center', cpuWarning && RUNNING_LOW_TEXT_CLASS_NAME)}
          data-testid="status-bar-resource-cpu-icon"
        >
          {icon}
        </span>
      ) : (
        <>
          {icon}
          {views.map((view, index) => (
            <Fragment key={view.metric}>
              {index === 0 ? null : (
                <span aria-hidden className="text-muted-foreground/60">
                  ·
                </span>
              )}
              <StatusBarMetric view={view} warning={view.metric === 'cpu' && cpuWarning} />
            </Fragment>
          ))}
        </>
      )}
    </button>
  )
}

/**
 * One reading. The dash is `aria-hidden` with a visually-hidden sentence beside it: an em dash
 * is decoration, and a screen reader left with it hears punctuation where a value should be.
 */
function StatusBarMetric(props: {
  readonly view: ResourceMetricView
  /** The value reads in the warning colour (CPU at the shared threshold). */
  readonly warning: boolean
}): ReactNode {
  const { view, warning } = props
  return (
    <TooltipWrapper label={view.detail} side="top" sideOffset={6} align={undefined}>
      <span
        className="inline-flex min-w-0 items-center gap-1"
        data-testid={`status-bar-resource-metric-${view.metric}`}
      >
        <span className="text-muted-foreground/80">{view.label}</span>
        {view.value === null ? (
          <>
            <span aria-hidden="true">{UNAVAILABLE_DASH}</span>
            <span className="sr-only">{view.label}: unavailable</span>
          </>
        ) : (
          <span className={cn('truncate', warning && RUNNING_LOW_TEXT_CLASS_NAME)}>
            {view.value}
          </span>
        )}
      </span>
    </TooltipWrapper>
  )
}
