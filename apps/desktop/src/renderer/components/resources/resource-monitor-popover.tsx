import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownNarrowWide, Laptop, Monitor, Search, X } from 'lucide-react'
import { type ResourceSystem, type ResourceUsage } from '@adamant/desktop-contract'
import { useColumnOverlayPlacement } from '@/components/layout/column-edge-context'
import {
  resourceMetricViews,
  resourceSegmentLabel,
  StatusBarResourceSegment,
} from '@/components/layout/status-bar/status-bar-resource-segment'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useResourceUsageQuery } from '@/hooks/api/use-app'
import { useCoarsePointer } from '@/hooks/ui/use-coarse-pointer'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { registerDynamicActionHandler } from '@/lib/keybindings/dispatch'
import { shortcutHintsVisible } from '@/lib/keybindings/shortcut-hints'
import { type ReadingPlacement } from '@/lib/layout/reading-density'
import {
  formatCpuPercent,
  formatMemoryBytes,
  formatRamSharePercent,
} from '@/lib/resources/format-resource-usage'
import { UNAVAILABLE_DASH } from '@/lib/resources/memory-metric'
import {
  cpuCoresLabel,
  cpuSharePercent,
  isResourceSortOption,
  memorySharePercent,
  resourceProcessRows,
  type ResourceProcessRow,
  type ResourceSortOption,
} from '@/lib/resources/resource-processes'
import { cn } from '@/lib/utils'
import { useTitleBarDragSuppression } from '@/stores/layout/title-bar-drag-store'
import {
  useResourceMonitorOpenStore,
  useResourceMonitorStore,
} from '@/stores/resources/resource-monitor-store'
import { useBindingForAction } from '@/stores/settings/keybinding-store'

const SORT_LABELS: Readonly<Record<ResourceSortOption, string>> = {
  memory: 'Memory',
  cpu: 'CPU',
  name: 'Name',
}

const METRIC_COLS = 'flex shrink-0 items-center tabular-nums tracking-tight'
const CPU_COL = 'w-14 text-right'
const MEM_COL = 'w-20 text-right'
// The current section pins to the top of the scroll region and gives way to the next one.
const STICKY_SECTION_HEADER = 'sticky top-0 z-20 border-b border-border/50 bg-popover'

/**
 * The resource readout and the panel it opens. One mount at a time owns the trigger: the status
 * bar's readout, or the icon the header and the side strip draw when the reading is parked there.
 * The panel opens toward the window from wherever that is.
 */
export function ResourceMonitorPopover(props: { readonly placement: ReadingPlacement }): ReactNode {
  const open = useResourceMonitorOpenStore((state) => state.open)
  const setOpen = useResourceMonitorOpenStore((state) => state.setOpen)
  const usage = useResourceUsageQuery()
  const chord = useBindingForAction('app.resources.open')
  // A panel anchored to the title band needs the band to stop swallowing clicks, so a click
  // there dismisses it.
  useTitleBarDragSuppression('resource-monitor', open)
  useEffect(
    () =>
      registerDynamicActionHandler('app.resources.open', () => {
        useResourceMonitorOpenStore.getState().toggle()
      }),
    [],
  )
  // Closed on unmount, so moving the reading to another bar never leaves a panel open nowhere.
  useEffect(() => () => useResourceMonitorOpenStore.getState().setOpen(false), [])

  const compact = props.placement === 'top-strip' || props.placement === 'side-strip-collapsed'
  const hint =
    chord === null || !shortcutHintsVisible()
      ? 'Resource Monitor'
      : `Resource Monitor (${formatChordForDisplay(chord)})`
  // The detailed readout carries its own per-metric hovers; the bare icon needs the numbers.
  const tooltip = compact
    ? `${hint} · ${resourceSegmentLabel(resourceMetricViews(usage.data)).replace('Resources: ', '')}`
    : null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipWrapper
        label={open ? null : tooltip}
        side={props.placement === 'status-bar' ? 'top' : 'bottom'}
        sideOffset={6}
        align={undefined}
      >
        <PopoverTrigger asChild>
          <StatusBarResourceSegment
            usage={usage.data}
            compact={compact}
            className={cn(
              compact && 'size-8 justify-center rounded-lg px-0',
              props.placement === 'side-strip' && 'w-full rounded-md',
            )}
          />
        </PopoverTrigger>
      </TooltipWrapper>
      <ResourceMonitorContent
        usage={usage.data}
        waiting={usage.isPending}
        contentSide={props.placement === 'status-bar' ? 'top' : 'bottom'}
      />
    </Popover>
  )
}

function ResourceMonitorContent(props: {
  readonly usage: ResourceUsage | undefined
  readonly waiting: boolean
  readonly contentSide: 'top' | 'bottom'
}): ReactNode {
  const placement = useColumnOverlayPlacement('foot')
  return (
    <PopoverContent
      align={placement?.align ?? 'end'}
      side={placement?.side ?? props.contentSide}
      sideOffset={8}
      collisionPadding={12}
      role="dialog"
      aria-label="Resources"
      layout="panel"
      className="w-[min(92vw,30rem)]"
      // The search field takes focus itself; see `ResourceSearchInput`.
      onOpenAutoFocus={(event) => event.preventDefault()}
    >
      <ResourceMonitorPanel usage={props.usage} waiting={props.waiting} />
    </PopoverContent>
  )
}

function ResourceMonitorPanel(props: {
  readonly usage: ResourceUsage | undefined
  readonly waiting: boolean
}): ReactNode {
  const { usage } = props
  const sortOption = useResourceMonitorStore((state) => state.sortOption)
  const setSortOption = useResourceMonitorStore((state) => state.setSortOption)
  const [searchQuery, setSearchQuery] = useState('')
  const rows = usage === undefined ? [] : resourceProcessRows(usage, sortOption, searchQuery)
  const searching = searchQuery.trim().length > 0

  return (
    <div className="min-w-0" data-testid="resource-monitor-panel">
      <div className="border-b border-border/60 px-3.5 pt-3 pb-3">
        <div className="flex items-center justify-between gap-3">
          <h4 className="min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground">
            Resources
          </h4>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground"
                aria-label="Sort resource rows"
              >
                <ArrowDownNarrowWide className="size-3.5" />
                <span>{SORT_LABELS[sortOption]}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuRadioGroup
                value={sortOption}
                onValueChange={(value) => {
                  if (isResourceSortOption(value)) setSortOption(value)
                }}
              >
                <DropdownMenuRadioItem value="memory">Memory</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="cpu">CPU</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="name">Name</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <ResourceSearchInput value={searchQuery} onChange={setSearchQuery} />

        {usage === undefined ? (
          <div className="mt-4 flex items-center gap-2 text-ui-xs text-muted-foreground">
            {props.waiting ? (
              <>
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                  tone="muted"
                />
                Waiting for the first reading.
              </>
            ) : (
              'Resources are read by the desktop app. There is no reading in this window.'
            )}
          </div>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-3 divide-x divide-border/50">
              <MetricBlock
                label="CPU"
                value={shareText(cpuSharePercent(usage.cpuPercent, usage.system))}
                detail={cpuCoresLabel(usage.cpuPercent, usage.system)}
              />
              <MetricBlock
                label="Memory"
                value={formatMemoryBytes(usage.memoryBytes)}
                detail="Working set, summed over the app's processes. Pages they share are counted once per process."
              />
              <MetricBlock label="RAM share" value={ramShareText(usage)} detail={null} />
            </div>
            <RamShareBar usage={usage} />
          </>
        )}
      </div>

      {usage === undefined ? null : (
        <div className="max-h-[min(58vh,32rem)] overflow-y-auto">
          <div className="border-b border-border/60 py-1">
            <div
              className={cn(
                'flex items-center justify-between px-3.5 py-1.5',
                STICKY_SECTION_HEADER,
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Monitor className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden />
                <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
                  Adamant Desktop
                </span>
                <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
                  {usage.processCount} {usage.processCount === 1 ? 'process' : 'processes'}
                </span>
              </div>
              <MetricPair
                cpuPercent={usage.cpuPercent}
                memoryBytes={usage.memoryBytes}
                system={usage.system}
                className="text-ui-sm text-foreground"
              />
            </div>
            {rows.map((row) => (
              <ProcessRow key={row.pid} row={row} system={usage.system} />
            ))}
            {searching && rows.length === 0 ? (
              <div className="px-3.5 py-6 text-center text-ui-xs text-muted-foreground">
                No processes match “{searchQuery.trim()}”.
              </div>
            ) : null}
          </div>
          {searching ? null : <SystemSection system={usage.system} />}
        </div>
      )}
    </div>
  )
}

function shareText(percent: number | null): string | null {
  return percent === null ? null : formatCpuPercent(percent)
}

function ramShareText(usage: ResourceUsage): string | null {
  const percent = memorySharePercent(usage.memoryBytes, usage.system)
  return percent === null ? null : formatRamSharePercent(percent)
}

function ResourceSearchInput(props: {
  readonly value: string
  readonly onChange: (value: string) => void
}): ReactNode {
  const inputRef = useRef<HTMLInputElement | null>(null)
  // The popover declines Radix's open-autofocus so this field can take it. On a touch pointer
  // that would raise a keyboard over a panel opened to read numbers, so it stands down there.
  const coarsePointer = useCoarsePointer()
  useLayoutEffect(() => {
    if (coarsePointer) return
    inputRef.current?.focus()
  }, [coarsePointer])

  return (
    <InputGroup className="mt-3 h-7">
      <InputGroupAddon align="inline-start">
        <Search className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder="Search processes…"
        aria-label="Search processes"
        autoComplete="off"
        spellCheck={false}
        className="[&::-webkit-search-cancel-button]:hidden"
      />
      {props.value.length > 0 ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="Clear process search"
            onClick={() => {
              props.onChange('')
              inputRef.current?.focus()
            }}
          >
            <X />
          </InputGroupButton>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  )
}

/**
 * `value` is `null` for an unavailable reading rather than a pre-rendered dash: the em dash is
 * decoration a screen reader must not be left with, so a visually-hidden sentence sits beside it.
 */
function MetricBlock(props: {
  readonly label: string
  readonly value: string | null
  readonly detail: string | null
}): ReactNode {
  const content = (
    <div
      className={cn(
        'min-w-0 px-3 first:pl-0 last:pr-0',
        props.detail === null
          ? null
          : 'rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
      )}
      tabIndex={props.detail === null ? undefined : 0}
    >
      <div className="text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
        {props.label}
      </div>
      <div className="mt-1 truncate text-lg text-foreground tabular-nums">
        {props.value === null ? (
          <>
            <span aria-hidden="true">{UNAVAILABLE_DASH}</span>
            <span className="sr-only">{props.label}: unavailable</span>
          </>
        ) : (
          props.value
        )}
      </div>
    </div>
  )
  if (props.detail === null) return content
  return (
    <TooltipWrapper
      label={<span className="block max-w-xs text-ui-xs">{props.detail}</span>}
      side="bottom"
      sideOffset={6}
      align="center"
    >
      {content}
    </TooltipWrapper>
  )
}

function memoryShareBarClass(sharePercent: number): string {
  if (sharePercent >= 35) return 'bg-destructive/80'
  if (sharePercent >= 20) return 'bg-warning/80'
  return 'bg-foreground/40'
}

function RamShareBar(props: { readonly usage: ResourceUsage }): ReactNode {
  const percent = memorySharePercent(props.usage.memoryBytes, props.usage.system)
  if (percent === null) return null
  // Only the bar and its ARIA value are bounded; the text above reports the raw ratio.
  const clamped = Math.min(100, Math.max(0, percent))
  return (
    <div
      className="mt-3 h-1 w-full overflow-hidden rounded-full bg-foreground/6"
      role="progressbar"
      aria-label="Share of this computer's memory"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cn(
          'h-full rounded-full transition-[width] duration-300',
          memoryShareBarClass(clamped),
        )}
        style={{ width: `${clamped}%` }}
      />
    </div>
  )
}

function ProcessRow(props: {
  readonly row: ResourceProcessRow
  readonly system: ResourceSystem
}): ReactNode {
  const { row } = props
  return (
    <div
      data-testid="resource-process-row"
      className="flex items-center justify-between gap-3 px-3.5 py-1 pl-7 text-muted-foreground transition-colors hover:bg-foreground/5"
    >
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span className="min-w-0 truncate text-ui-xs text-foreground/90">{row.label}</span>
        {row.kind === null ? null : (
          <span className="shrink-0 text-ui-xs text-muted-foreground/70">{row.kind}</span>
        )}
        <span className="shrink-0 font-mono text-code-xs text-muted-foreground/60 tabular-nums">
          {row.pid}
        </span>
      </div>
      <MetricPair
        cpuPercent={row.cpuPercent}
        memoryBytes={row.memoryBytes}
        system={props.system}
        className="text-ui-xs text-muted-foreground/80"
      />
    </div>
  )
}

/** CPU and memory in two fixed columns, so headers and rows share one right edge. */
function MetricPair(props: {
  readonly cpuPercent: number
  readonly memoryBytes: number
  readonly system: ResourceSystem
  readonly className: string
}): ReactNode {
  const share = cpuSharePercent(props.cpuPercent, props.system)
  return (
    <div className={cn(METRIC_COLS, props.className)}>
      <TooltipWrapper
        label={cpuCoresLabel(props.cpuPercent, props.system) ?? 'Core count unavailable.'}
        side="left"
        sideOffset={6}
        align="center"
      >
        <span className={CPU_COL}>
          {share === null ? UNAVAILABLE_DASH : formatCpuPercent(share)}
        </span>
      </TooltipWrapper>
      <span className={MEM_COL}>{formatMemoryBytes(props.memoryBytes)}</span>
    </div>
  )
}

/** The machine the shares above are taken of. */
function SystemSection(props: { readonly system: ResourceSystem }): ReactNode {
  const { system } = props
  const rows: ReadonlyArray<readonly [string, string]> = [
    ['Processors', `${system.cpuCount} ${system.cpuCount === 1 ? 'core' : 'cores'}`],
    ['Memory', formatMemoryBytes(system.totalMemoryBytes)],
    ['Free memory', formatMemoryBytes(system.freeMemoryBytes)],
  ]
  return (
    <div className="py-1">
      <div className={cn('flex items-center px-3.5 py-1.5', STICKY_SECTION_HEADER)}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Laptop className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden />
          <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
            This computer
          </span>
        </div>
      </div>
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="flex items-center justify-between gap-3 px-3.5 py-1 pl-7 text-ui-xs text-muted-foreground"
        >
          <span className="min-w-0 truncate">{label}</span>
          <span className="shrink-0 text-muted-foreground/80 tabular-nums">{value}</span>
        </div>
      ))}
    </div>
  )
}
