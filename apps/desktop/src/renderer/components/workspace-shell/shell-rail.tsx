import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { shellPanelDomId, type ShellPanel } from '@/components/workspace-shell/shell-types'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { DropLine } from '@/components/ui/drop-line'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { cn } from '@/lib/utils'
import {
  useWorkspaceViewStore,
  visiblePanels,
  type ShellSurface,
} from '@/stores/workspace-view/workspace-view-store'

interface ShellRailProps<Id extends string> {
  /** The surface's `useId`, which scopes the ids the rail and the sidebar share. */
  readonly scopeId: string
  /** Prefix for test ids, e.g. `heal` gives `heal-rail`. */
  readonly testId: string
  /** What the rail is, for a screen reader: "Heal panels". */
  readonly label: string
  /** Whose rail this is: each surface remembers its own hidden panels. */
  readonly surface: ShellSurface
  /** Every panel the surface has, in rail order, hidden ones included. */
  readonly panels: ReadonlyArray<ShellPanel<Id>>
  /** The panel the sidebar shows; null while the sidebar is collapsed. */
  readonly activePanel: Id | null
  /**
   * Icons that stay lit beside `activePanel`, because one sidebar is drawing them too.
   * Omitted when the sidebar holds a single panel.
   */
  readonly groupedWith?: ReadonlyArray<Id>
  /**
   * The element every lit icon names. Omitted when each icon names its own panel.
   */
  readonly controlsId?: string
  /** Clicked a panel's icon: the owner opens it, or collapses the sidebar if it is the open one. */
  readonly onSelect: (panel: Id) => void
  /**
   * A sidebar sits against this rail, so the rail draws the line between them.
   * While the sidebar is collapsed the pane frame draws that edge instead, and
   * a second line here would sit on top of it.
   */
  readonly dividesSidebar: boolean
}

// Past 99 the number stops being read anyway.
const MAX_COUNT_SHOWN = 99

/** Moves focus along the rail the way a vertical tablist does; activation stays a click. */
function handleRailKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'))
  const current = tabs.findIndex((tab) => tab === document.activeElement)
  if (current === -1 || tabs.length === 0) return
  const last = tabs.length - 1
  let next: number
  switch (event.key) {
    case 'ArrowDown':
      next = current === last ? 0 : current + 1
      break
    case 'ArrowUp':
      next = current === 0 ? last : current - 1
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = last
      break
    default:
      return
  }
  event.preventDefault()
  tabs[next]?.focus()
}

/** The panels a surface's rail shows now: all of them less the ones the user hid. */
export function useVisibleShellPanels<Id extends string>(
  surface: ShellSurface,
  panels: ReadonlyArray<ShellPanel<Id>>,
): ReadonlyArray<ShellPanel<Id>> {
  const hidden = useWorkspaceViewStore((state) => state.hiddenPanels[surface])
  const shown = visiblePanels(
    panels.map((panel) => panel.id),
    hidden,
  )
  return panels.filter((panel) => shown.includes(panel.id))
}

/**
 * The column of panel icons beside the sidebar. Always visible: clicking an icon opens its
 * panel, and clicking an icon that is already on screen collapses the sidebar and leaves the
 * rail. Icons in `groupedWith` stay lit with the open one, for a sidebar that holds several
 * panels. A right click, on an icon or on the rail, chooses which panels it shows.
 */
export function ShellRail<Id extends string>(props: ShellRailProps<Id>): ReactNode {
  const { activePanel, panels, surface, testId } = props
  const groupedWith = props.groupedWith ?? []
  const controlsId = props.controlsId ?? null
  const shown = useVisibleShellPanels(surface, panels)
  const hiddenCount = panels.length - shown.length
  const setPanelHidden = useWorkspaceViewStore((state) => state.setPanelHidden)
  const resetHiddenPanels = useWorkspaceViewStore((state) => state.resetHiddenPanels)
  // The icon the pointer was on when the menu opened; null for the rail's empty space.
  const [pointed, setPointed] = useState<Id | null>(null)
  const pointedPanel = shown.find((panel) => panel.id === pointed) ?? null
  // One tab stop for the whole rail: the open panel's icon, or the first while collapsed.
  const tabStop = shown.find((panel) => panel.id === activePanel)?.id ?? shown[0]?.id ?? null
  const ids = panels.map((panel) => panel.id)
  const lastShown = shown.length === 1

  const setHidden = (panel: ShellPanel<Id>, hide: boolean): void => {
    setPanelHidden(surface, ids, panel.id, hide)
    if (!hide || panel.id !== activePanel) return
    // The sidebar cannot go on showing a panel its rail no longer has.
    const next = shown.find((candidate) => candidate.id !== panel.id)
    if (next !== undefined) props.onSelect(next.id)
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="tablist"
          aria-label={props.label}
          aria-orientation="vertical"
          data-testid={`${testId}-rail`}
          onKeyDown={handleRailKeyDown}
          onContextMenu={(event) => {
            if (event.target === event.currentTarget) setPointed(null)
          }}
          className={cn(
            'flex h-full w-10 shrink-0 flex-col items-center gap-1 overflow-y-auto border-t border-canvas-border/70 bg-canvas py-2',
            props.dividesSidebar && 'border-r border-canvas-border/70',
          )}
        >
          {shown.map((panel) => (
            <ShellRailButton
              key={panel.id}
              scopeId={props.scopeId}
              testId={testId}
              panel={panel}
              marked={panel.id === activePanel || groupedWith.includes(panel.id)}
              selected={panel.id === activePanel}
              controlsId={controlsId}
              focusable={panel.id === tabStop}
              onSelect={props.onSelect}
              onPoint={setPointed}
            />
          ))}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56" data-testid={`${testId}-rail-menu`}>
        {pointedPanel !== null && !lastShown ? (
          <>
            <ContextMenuItem onSelect={() => setHidden(pointedPanel, true)}>
              {`Hide '${pointedPanel.title}'`}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        ) : null}
        {panels.map((panel) => {
          const visible = shown.some((candidate) => candidate.id === panel.id)
          return (
            <ContextMenuCheckboxItem
              key={panel.id}
              checked={visible}
              // The last panel on the rail stays: the sidebar always has one to draw.
              disabled={visible && lastShown}
              onCheckedChange={(checked) => setHidden(panel, !checked)}
            >
              <panel.icon aria-hidden className="size-3.5 text-muted-foreground" />
              {panel.title}
            </ContextMenuCheckboxItem>
          )
        })}
        {hiddenCount > 0 ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => resetHiddenPanels(surface)}>
              Reset panel visibility
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function ShellRailButton<Id extends string>(props: {
  readonly scopeId: string
  readonly testId: string
  readonly panel: ShellPanel<Id>
  /** Drawn as open: the selected panel, or one sharing its sidebar. */
  readonly marked: boolean
  /** The tab the sidebar reports as selected. One of a shared sidebar. */
  readonly selected: boolean
  /** Set when every marked icon names one element. */
  readonly controlsId: string | null
  readonly focusable: boolean
  readonly onSelect: (panel: Id) => void
  readonly onPoint: (panel: Id) => void
}): ReactNode {
  const { panel, marked, testId } = props
  const Icon = panel.icon
  const label = panel.count > 0 ? `${panel.title}, ${String(panel.count)}` : panel.title
  return (
    <TooltipWrapper label={panel.title} side="right" sideOffset={4} align="center">
      <Button
        type="button"
        role="tab"
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        aria-selected={props.selected}
        aria-controls={
          marked ? (props.controlsId ?? shellPanelDomId(props.scopeId, panel.id)) : undefined
        }
        tabIndex={props.focusable ? 0 : -1}
        data-testid={`${testId}-rail-${panel.id}`}
        onClick={() => props.onSelect(panel.id)}
        onContextMenu={() => props.onPoint(panel.id)}
        className={cn(
          'relative size-8 rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
          marked && 'text-foreground',
        )}
      >
        <Icon aria-hidden className="size-4" />
        {marked ? (
          <DropLine
            orientation="vertical"
            glow={false}
            className="absolute inset-y-1 left-0 rounded-l-none rounded-r"
            testId={`${testId}-rail-active-bar`}
          />
        ) : null}
        {panel.count > 0 ? (
          <span
            aria-hidden
            data-testid={`${testId}-rail-count-${panel.id}`}
            className="pointer-events-none absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-foreground/80 px-0.5 text-[0.5625rem] leading-none font-semibold text-background tabular-nums ring-2 ring-canvas"
          >
            {panel.count > MAX_COUNT_SHOWN ? `${String(MAX_COUNT_SHOWN)}+` : panel.count}
          </span>
        ) : null}
      </Button>
    </TooltipWrapper>
  )
}
