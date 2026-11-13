import {
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'
import {
  PANE_DRAG_MIME,
  beginPaneDrag,
  draggedPane,
  endPaneDrag,
} from '@/components/workspace-shell/pane-drag'
import {
  paneBodyDomId,
  paneTabDomId,
  type PaneCanvasController,
  type PaneDescriptor,
  type PaneOpenerItem,
} from '@/components/workspace-shell/shell-types'
import { useStripOverflow } from '@/components/workspace-shell/use-strip-overflow'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { DropLine } from '@/components/ui/drop-line'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useHorizontalWheelScroll } from '@/hooks/use-horizontal-wheel-scroll'
import { type PaneActionId } from '@/lib/keybindings/actions'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { cn } from '@/lib/utils'
import { useBindingForAction } from '@/stores/settings/keybinding-store'
import {
  paneDropIndex,
  startsKindRun,
  type PaneGroupId,
  type PanePolicy,
} from '@/stores/workspace-view/pane-layout'

interface PaneTabStripProps<Id extends string> {
  /** The surface's `useId`, which scopes the ids a tab and its pane body share. */
  readonly scopeId: string
  /** Prefix for test ids, e.g. `heal` gives `heal-tab-changes`. */
  readonly testId: string
  readonly groupId: PaneGroupId
  readonly tabs: ReadonlyArray<Id>
  readonly activeTab: Id
  /** Every open tab in either group: what a drag over this strip can be carrying. */
  readonly openTabs: ReadonlyArray<Id>
  /** This group was used last: its active tab carries the primary line, the other's a muted one. */
  readonly focused: boolean
  readonly policy: PanePolicy<Id>
  readonly describe: (pane: Id) => PaneDescriptor
  readonly controller: PaneCanvasController<Id>
  /** The "+" menu's rows. An empty list draws no "+". */
  readonly opener: ReadonlyArray<PaneOpenerItem>
  /** The strip's own buttons, at its right edge: split, or close the group. */
  readonly actions: ReactNode
}

/** Where a dragged tab would land: in front of this tab, or after the last one. */
type DropMark<Id extends string> = { readonly before: Id | null }

/** Left and right move focus along the strip; Enter or Space on a tab shows it. */
function handleStripKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'))
  const current = tabs.findIndex((tab) => tab === document.activeElement)
  if (current === -1) return
  const step = event.key === 'ArrowRight' ? 1 : -1
  event.preventDefault()
  tabs[(current + step + tabs.length) % tabs.length]?.focus()
}

/**
 * One group's tab strip. Tabs of a kind sit together with a gap before the next kind; when they
 * do not all fit the strip scrolls, fades at the edge that has more, and lists the cut-off tabs
 * in a menu. The "+" after the tabs opens a pane; the group's own buttons sit at the far right.
 */
export function PaneTabStrip<Id extends string>(props: PaneTabStripProps<Id>): ReactNode {
  const { controller, groupId, policy, scopeId, tabs, testId } = props
  const handleWheel = useHorizontalWheelScroll()
  // Taken apart here: `setScroller` is a ref callback, and an object that holds one reads as a
  // ref to the compiler, which would then refuse every other field of it during render.
  const {
    scroller,
    setScroller,
    reveal,
    fadeStart,
    fadeEnd,
    hidden: cutOff,
  } = useStripOverflow(props.activeTab)
  const [drop, setDrop] = useState<DropMark<Id> | null>(null)

  /** The dragged tab and the place it was dropped at, counted in this strip's tabs. */
  const dropTarget = (event: DragEvent<HTMLDivElement>): { pane: Id; index: number } | null => {
    const dragged = draggedPane(scopeId)
    const pane = props.openTabs.find((tab) => tab === dragged)
    if (pane === undefined || pane === policy.anchor) return null
    const elements = Array.from(scroller?.querySelectorAll<HTMLElement>('[data-pane-tab]') ?? [])
    // In front of the first tab whose middle the pointer has not passed, else after the last.
    const index = elements.findIndex((element) => {
      const rect = element.getBoundingClientRect()
      return event.clientX < rect.left + rect.width / 2
    })
    return { pane, index: index === -1 ? tabs.length : index }
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    const target = dropTarget(event)
    if (target === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rest = tabs.filter((tab) => tab !== target.pane)
    const before = rest[paneDropIndex(tabs, target.pane, target.index, policy)] ?? null
    setDrop((current) => (current !== null && current.before === before ? current : { before }))
  }
  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    const target = dropTarget(event)
    setDrop(null)
    endPaneDrag()
    if (target === null) return
    event.preventDefault()
    controller.move(target.pane, groupId, target.index)
  }
  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    // Moving between the strip's own children is not leaving it.
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return
    }
    setDrop(null)
  }

  const closable = tabs.filter((tab) => tab !== policy.anchor)
  const hidden = tabs.filter((tab) => cutOff.includes(tab))

  return (
    <div
      data-testid={`${testId}-pane-tabs`}
      data-group-id={groupId}
      data-focused={props.focused ? 'true' : 'false'}
      className="relative flex h-9 shrink-0 items-stretch border-b border-canvas-border/70 bg-canvas"
    >
      <div
        className="flex min-w-0 flex-1 items-stretch"
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onDragLeave={handleDragLeave}
      >
        <div className="relative flex min-w-0 items-stretch">
          <div
            ref={setScroller}
            role="tablist"
            aria-label={groupId === 'primary' ? 'Open panes' : 'Open panes, second group'}
            onWheel={handleWheel}
            onKeyDown={handleStripKeyDown}
            className="no-scrollbar flex min-w-0 touch-pan-x items-stretch overflow-x-auto overscroll-x-contain"
          >
            {tabs.map((pane, index) => (
              <PaneTab
                key={pane}
                scopeId={scopeId}
                testId={testId}
                groupId={groupId}
                pane={pane}
                descriptor={props.describe(pane)}
                active={pane === props.activeTab}
                groupFocused={props.focused}
                pinned={pane === policy.anchor}
                startsKind={startsKindRun(tabs, index, policy.kindOf)}
                dropBefore={drop !== null && drop.before === pane}
                canCloseOthers={closable.some((tab) => tab !== pane)}
                canCloseRight={tabs.slice(index + 1).some((tab) => tab !== policy.anchor)}
                controller={controller}
                onDragFinish={() => setDrop(null)}
              />
            ))}
            {drop !== null && drop.before === null ? (
              <div aria-hidden className="relative w-0 shrink-0">
                <DropLine
                  orientation="vertical"
                  glow
                  className="absolute inset-y-1 -left-px z-10"
                  testId={`${testId}-tab-drop-end`}
                />
              </div>
            ) : null}
          </div>
          <StripFade side="start" shown={fadeStart} />
          <StripFade side="end" shown={fadeEnd} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5 px-1">
          {hidden.length === 0 ? null : (
            <MoreTabsMenu
              testId={testId}
              tabs={hidden}
              describe={props.describe}
              onSelect={(pane) => {
                controller.select(groupId, pane)
                reveal(pane)
              }}
            />
          )}
          {props.opener.length === 0 ? null : (
            <PaneOpenerMenu testId={testId} items={props.opener} />
          )}
        </div>
        {/* The empty stretch of the strip: dropping here puts the tab last. */}
        <div aria-hidden className="min-w-0 flex-1" />
      </div>
      {/* Every tab already draws its own right border, so a border here too would
          stack two hairlines. Only an empty strip has no tab to supply it. */}
      <div
        className={cn(
          'flex shrink-0 items-center gap-0.5 bg-canvas px-1',
          tabs.length === 0 && 'border-l border-canvas-border/70',
        )}
      >
        {props.actions}
      </div>
    </div>
  )
}

/** The wash over a strip's edge that says there are more tabs that way. */
function StripFade(props: { readonly side: 'start' | 'end'; readonly shown: boolean }): ReactNode {
  return (
    <div
      aria-hidden
      data-shown={props.shown ? 'true' : 'false'}
      className={cn(
        'pointer-events-none absolute inset-y-0 z-10 w-8 opacity-0 transition-opacity duration-150 data-[shown=true]:opacity-100',
        props.side === 'start'
          ? 'left-0 bg-linear-to-r from-canvas to-transparent'
          : 'right-0 bg-linear-to-l from-canvas to-transparent',
      )}
    />
  )
}

function MenuChord(props: { readonly action: PaneActionId }): ReactNode {
  const chord = useBindingForAction(props.action)
  if (chord === null) return null
  return (
    <span className="ml-auto pl-6 text-ui-xs text-muted-foreground tabular-nums">
      {formatChordForDisplay(chord)}
    </span>
  )
}

function PaneTab<Id extends string>(props: {
  readonly scopeId: string
  readonly testId: string
  readonly groupId: PaneGroupId
  readonly pane: Id
  readonly descriptor: PaneDescriptor
  readonly active: boolean
  readonly groupFocused: boolean
  /** The surface's anchor: it does not close, move or split off. */
  readonly pinned: boolean
  /** The first tab of its kind after a tab of another: it stands a step apart. */
  readonly startsKind: boolean
  /** A dragged tab would land in front of this one. */
  readonly dropBefore: boolean
  readonly canCloseOthers: boolean
  readonly canCloseRight: boolean
  readonly controller: PaneCanvasController<Id>
  readonly onDragFinish: () => void
}): ReactNode {
  const { pane, active, groupId, scopeId, controller, descriptor, pinned, testId } = props
  const Icon = descriptor.icon

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // The close button inside the tab handles its own keys.
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      controller.select(groupId, pane)
      return
    }
    if (!pinned && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault()
      controller.close(pane)
    }
  }
  const handleAuxClick = (event: MouseEvent<HTMLDivElement>): void => {
    // Middle-click closes.
    if (event.button !== 1 || pinned) return
    event.preventDefault()
    controller.close(pane)
  }
  const handleMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    // Without this a middle press starts the browser's autoscroll before the click lands.
    if (event.button === 1) event.preventDefault()
  }
  const handleClose = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    controller.close(pane)
  }
  const handleDragStart = (event: DragEvent<HTMLDivElement>): void => {
    if (pinned) {
      event.preventDefault()
      return
    }
    beginPaneDrag(scopeId, pane)
    event.dataTransfer.effectAllowed = 'move'
    // Firefox starts no drag without data; the strips read the pane from `pane-drag`.
    event.dataTransfer.setData(PANE_DRAG_MIME, pane)
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="tab"
          id={paneTabDomId(scopeId, groupId, pane)}
          aria-selected={active}
          aria-controls={paneBodyDomId(scopeId, groupId, pane)}
          tabIndex={active ? 0 : -1}
          draggable={!pinned}
          data-pane-tab={pane}
          data-testid={`${testId}-tab-${pane}`}
          data-active={active ? 'true' : 'false'}
          data-globally-active={active && props.groupFocused ? 'true' : 'false'}
          onClick={() => controller.select(groupId, pane)}
          onKeyDown={handleKeyDown}
          onAuxClick={handleAuxClick}
          onMouseDown={handleMouseDown}
          onDragStart={handleDragStart}
          onDragEnd={() => {
            endPaneDrag()
            props.onDragFinish()
          }}
          // No fixed height: the tab stretches to the scroller's row, which is the strip's h-9
          // less its border. `pt-px` keeps the icon and title on the strip's full centre line.
          className={cn(
            'group relative flex shrink-0 cursor-pointer items-center gap-1.5 border-r border-canvas-border/70 px-3 pt-px text-ui-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            'transition-[background-color,color] duration-300 ease-spring',
            'hover:bg-card/60 active:scale-97',
            active && 'bg-(--app-background) text-canvas-foreground',
            !active && 'text-muted-foreground hover:text-foreground/90',
            !pinned && 'pr-1.5',
            props.startsKind && 'ml-1.5 border-l',
          )}
        >
          {active ? (
            <DropLine
              orientation="horizontal"
              glow={false}
              className={cn(
                'absolute inset-x-0 top-0 origin-left animate-in duration-300 ease-spring fade-in slide-in-from-left-2',
                !props.groupFocused && 'bg-foreground/20',
              )}
              testId={`${testId}-tab-active-accent`}
            />
          ) : null}
          {props.dropBefore ? (
            <DropLine
              orientation="vertical"
              glow
              className="absolute inset-y-1 -left-px z-10"
              testId={`${testId}-tab-drop-before`}
            />
          ) : null}
          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <TooltipWrapper label={descriptor.detail} side="bottom" sideOffset={8} align="start">
            <span
              className={cn(
                'max-w-[24ch] min-w-[7ch] truncate',
                active ? 'font-medium' : 'font-normal',
              )}
            >
              {descriptor.title}
            </span>
          </TooltipWrapper>
          {pinned ? null : (
            <button
              type="button"
              onClick={handleClose}
              aria-label={
                descriptor.modified === true
                  ? `Close ${descriptor.title} (unsaved changes)`
                  : `Close ${descriptor.title}`
              }
              // Reached by the pointer and, on the active tab, by Delete; a tab stop per tab
              // would double the stops in the strip.
              tabIndex={-1}
              data-testid={`${testId}-tab-close-${pane}`}
              data-modified={descriptor.modified === true ? 'true' : undefined}
              className={cn(
                'group/close inline-flex size-4 shrink-0 items-center justify-center rounded-sm opacity-0 transition-[background-color,color,opacity] hover:bg-foreground/5 focus-visible:opacity-100',
                'group-focus-within:opacity-100 group-hover:opacity-100',
                (active || descriptor.modified === true) && 'opacity-100',
              )}
            >
              {descriptor.modified === true ? (
                <>
                  <span
                    aria-hidden
                    data-testid={`${testId}-tab-modified-${pane}`}
                    className="size-2 rounded-full bg-foreground/70 group-hover/close:hidden"
                  />
                  <X aria-hidden className="hidden size-3 group-hover/close:block" />
                </>
              ) : (
                <X aria-hidden className="size-3" />
              )}
            </button>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56" data-testid={`${testId}-tab-menu`}>
        <ContextMenuItem disabled={pinned} onSelect={() => controller.close(pane)}>
          Close
          <MenuChord action="pane.tab.close" />
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!props.canCloseOthers}
          onSelect={() => controller.closeOthers(groupId, pane)}
        >
          Close others
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!props.canCloseRight}
          onSelect={() => controller.closeToRight(groupId, pane)}
        >
          Close to the right
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={pinned} onSelect={() => controller.split(pane, 'row')}>
          Split right
          <MenuChord action="pane.split.right" />
        </ContextMenuItem>
        <ContextMenuItem disabled={pinned} onSelect={() => controller.split(pane, 'column')}>
          Split down
          <MenuChord action="pane.split.down" />
        </ContextMenuItem>
        <ContextMenuItem disabled={pinned} onSelect={() => controller.moveToOtherGroup(pane)}>
          Move to the other group
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** The cut-off tabs, searchable: picking one shows it and scrolls the strip to it. */
function MoreTabsMenu<Id extends string>(props: {
  readonly testId: string
  readonly tabs: ReadonlyArray<Id>
  readonly describe: (pane: Id) => PaneDescriptor
  readonly onSelect: (pane: Id) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const label = `${String(props.tabs.length)} more`
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={`${label} tabs`}
          data-testid={`${props.testId}-tabs-more`}
          className="text-muted-foreground tabular-nums"
        >
          {label}
          <ChevronDown aria-hidden className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" layout="panel" className="w-[min(90vw,20rem)]">
        <Command variant="embedded" selection="flat" label="Search tabs">
          <CommandInput placeholder="Search tabs…" aria-label="Search tabs" />
          <CommandList>
            <CommandEmpty>No matching tabs.</CommandEmpty>
            <CommandGroup heading="Tabs out of view">
              {props.tabs.map((pane) => {
                const descriptor = props.describe(pane)
                const Icon = descriptor.icon
                return (
                  <CommandItem
                    key={pane}
                    value={pane}
                    keywords={[descriptor.title, descriptor.detail ?? '']}
                    onSelect={() => {
                      setOpen(false)
                      props.onSelect(pane)
                    }}
                  >
                    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{descriptor.title}</span>
                    {descriptor.detail === null ? null : (
                      <span className="max-w-[50%] truncate text-ui-xs text-muted-foreground">
                        {descriptor.detail}
                      </span>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** The "+" after the tabs: what can be opened as a pane here, each with its shortcut. */
function PaneOpenerMenu(props: {
  readonly testId: string
  readonly items: ReadonlyArray<PaneOpenerItem>
}): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <TooltipWrapper label="Open a pane" side="bottom" sideOffset={4} align="center">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Open a pane"
            data-testid={`${props.testId}-pane-opener`}
          >
            <Plus className="size-4" />
          </Button>
        </TooltipWrapper>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        {props.items.map((item) => {
          const Icon = item.icon
          return (
            <DropdownMenuItem
              key={item.id}
              disabled={item.disabledReason !== null}
              data-testid={`${props.testId}-pane-opener-${item.id}`}
              onSelect={item.onSelect}
            >
              <Icon aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="flex min-w-0 flex-col">
                <span>{item.label}</span>
                {item.disabledReason === null ? null : (
                  <span className="text-ui-xs text-muted-foreground">{item.disabledReason}</span>
                )}
              </span>
              {item.shortcut === null ? null : (
                <DropdownMenuShortcut className="pl-6 tabular-nums">
                  {formatChordForDisplay(item.shortcut)}
                </DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
