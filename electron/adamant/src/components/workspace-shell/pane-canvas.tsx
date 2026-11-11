import { useRef, type MouseEvent, type ReactNode } from 'react'
import { Columns2, X } from 'lucide-react'
import { TabBodySelectedContext } from '@/components/epic-canvas/canvas/tab-body-selected-context'
import {
  inFlowPointerDragHandleAxisClassName,
  usePointerDragCommit,
} from '@/components/epic-canvas/canvas/use-pointer-drag-commit'
import { PaneTabStrip } from '@/components/workspace-shell/pane-tab-strip'
import {
  paneBodyDomId,
  paneTabDomId,
  type PaneCanvasController,
  type PaneDescriptor,
  type PaneOpenerItem,
} from '@/components/workspace-shell/shell-types'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { cn } from '@/lib/utils'
import {
  SPLIT_DEFAULT_RATIO,
  SPLIT_MAX_RATIO,
  SPLIT_MIN_RATIO,
  clampSplitRatio,
  type PaneGroup,
  type PaneGroupId,
  type PaneLayout,
  type PanePolicy,
  type SplitDirection,
} from '@/stores/workspace-view/pane-layout'

interface PaneCanvasProps<Id extends string> {
  /** The surface's `useId`, which scopes the ids a tab and its pane body share. */
  readonly scopeId: string
  /** Prefix for test ids, e.g. `heal` gives `heal-canvas`. */
  readonly testId: string
  readonly layout: PaneLayout<Id>
  readonly policy: PanePolicy<Id>
  readonly describe: (pane: Id) => PaneDescriptor
  /** Draws one pane's body. The canvas knows tabs and groups, not what a pane holds. */
  readonly renderPane: (pane: Id) => ReactNode
  readonly controller: PaneCanvasController<Id>
  /** The "+" menu's rows, the same in both groups. */
  readonly opener: ReadonlyArray<PaneOpenerItem>
  /** What the split button says while the showing tab is the one that cannot move. */
  readonly splitBlockedReason: string
  /**
   * What splitting the anchor does, for a surface that opens a new pane beside it rather than
   * refusing. Without it the anchor cannot split, because it never moves.
   */
  readonly splitAnchor?: (direction: SplitDirection) => void
}

const KEYBOARD_STEP_RATIO = 0.05

/**
 * A surface's canvas: one tab group, or two with a divider between them, side by side or
 * stacked. Every open tab's body stays mounted behind the showing one, so switching tabs keeps
 * each pane's scroll and a terminal keeps its screen.
 */
export function PaneCanvas<Id extends string>(props: PaneCanvasProps<Id>): ReactNode {
  const { controller, layout, testId } = props
  const secondary = layout.secondary
  const stacked = layout.direction === 'column'
  const openTabs =
    secondary === null ? layout.primary.tabs : [...layout.primary.tabs, ...secondary.tabs]
  return (
    <div
      data-testid={`${testId}-canvas`}
      data-split={secondary === null ? 'false' : 'true'}
      data-direction={layout.direction}
      className={cn(
        'canvas-token-scope relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-canvas text-canvas-foreground',
        stacked ? 'flex-col' : 'flex-row',
      )}
    >
      <div
        data-split-child
        className="relative min-h-0 min-w-0"
        style={{
          flexGrow: secondary === null ? 1 : layout.splitRatio,
          flexBasis: 0,
          flexShrink: 1,
        }}
      >
        <PaneGroupView
          {...props}
          groupId="primary"
          group={layout.primary}
          openTabs={openTabs}
          focused={layout.focused === 'primary'}
        />
      </div>
      {secondary === null ? null : (
        <>
          <SplitHandle
            testId={testId}
            direction={layout.direction}
            ratio={layout.splitRatio}
            onCommit={controller.setSplitRatio}
          />
          <div
            data-split-child
            className="relative min-h-0 min-w-0"
            style={{ flexGrow: 1 - layout.splitRatio, flexBasis: 0, flexShrink: 1 }}
          >
            <PaneGroupView
              {...props}
              groupId="secondary"
              group={secondary}
              openTabs={openTabs}
              focused={layout.focused === 'secondary'}
            />
          </div>
        </>
      )}
    </div>
  )
}

function PaneGroupView<Id extends string>(
  props: PaneCanvasProps<Id> & {
    readonly groupId: PaneGroupId
    readonly group: PaneGroup<Id>
    readonly openTabs: ReadonlyArray<Id>
    readonly focused: boolean
  },
): ReactNode {
  const { controller, group, groupId, policy, scopeId, testId } = props
  const focus = (): void => controller.focusGroup(groupId)

  return (
    <section
      aria-label={groupId === 'primary' ? 'Panes' : 'Panes, second group'}
      data-testid={`${testId}-pane-group-${groupId}`}
      data-group-id={groupId}
      data-focused={props.focused ? 'true' : 'false'}
      // A click or a keyboard focus anywhere in the group makes it the focused one.
      onPointerDownCapture={focus}
      onFocusCapture={focus}
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas"
    >
      <PaneTabStrip
        scopeId={scopeId}
        testId={testId}
        groupId={groupId}
        tabs={group.tabs}
        activeTab={group.active}
        openTabs={props.openTabs}
        focused={props.focused}
        policy={policy}
        describe={props.describe}
        controller={controller}
        opener={props.opener}
        actions={
          groupId === 'primary' ? (
            <SplitButton
              testId={testId}
              enabled={group.active !== policy.anchor || props.splitAnchor !== undefined}
              blockedReason={props.splitBlockedReason}
              onSplit={(direction) => {
                if (group.active === policy.anchor) props.splitAnchor?.(direction)
                else controller.split(group.active, direction)
              }}
            />
          ) : (
            <TooltipWrapper label="Close group" side="bottom" sideOffset={4} align="end">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close group"
                data-testid={`${testId}-pane-close-group`}
                onClick={controller.closeSecondaryGroup}
              >
                <X className="size-4" />
              </Button>
            </TooltipWrapper>
          )
        }
      />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {group.tabs.map((pane) => {
          const selected = pane === group.active
          return (
            <div
              key={pane}
              role="tabpanel"
              id={paneBodyDomId(scopeId, groupId, pane)}
              aria-labelledby={paneTabDomId(scopeId, groupId, pane)}
              data-testid={`${testId}-pane-${pane}`}
              data-selected={selected ? 'true' : 'false'}
              // `invisible`, not `hidden`: a body that keeps its box keeps its scroll position.
              className={cn(
                'absolute inset-0 flex min-h-0 flex-col',
                selected ? 'visible' : 'pointer-events-none invisible',
              )}
            >
              <TabBodySelectedContext value={selected}>
                {props.renderPane(pane)}
              </TabBodySelectedContext>
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** Splits the showing tab off: to the right on a click, down on a Shift-click. */
function SplitButton(props: {
  readonly testId: string
  readonly enabled: boolean
  readonly blockedReason: string
  readonly onSplit: (direction: SplitDirection) => void
}): ReactNode {
  const { enabled } = props
  return (
    <TooltipWrapper
      label={enabled ? 'Split right. Shift-click to split down.' : props.blockedReason}
      side="bottom"
      sideOffset={4}
      align="end"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Split right"
        // `aria-disabled`, not `disabled`: a disabled button takes no pointer events, and the
        // tooltip is where this one says why it does nothing.
        aria-disabled={!enabled}
        data-testid={`${props.testId}-pane-split`}
        onClick={(event: MouseEvent<HTMLButtonElement>) => {
          if (enabled) props.onSplit(event.shiftKey ? 'column' : 'row')
        }}
        className="aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
      >
        <Columns2 className="size-4" />
      </Button>
    </TooltipWrapper>
  )
}

interface SplitDragState {
  readonly extent: number
  readonly previousChild: HTMLElement
  readonly nextChild: HTMLElement
  latestRatio: number
}

function isSplitChild(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.dataset.splitChild !== undefined
}

/**
 * The divider between the two groups. While it is dragged no React state changes: it writes
 * `flex-grow` on the two groups each frame and commits the ratio once on release. Double-click
 * resets to half and half; the arrow keys move it five points.
 */
function SplitHandle(props: {
  readonly testId: string
  readonly direction: SplitDirection
  readonly ratio: number
  readonly onCommit: (ratio: number) => void
}): ReactNode {
  const { ratio, onCommit } = props
  const axis = props.direction === 'row' ? 'horizontal' : 'vertical'
  const dragRef = useRef<SplitDragState | null>(null)
  // What the keys last asked for: a held arrow key outruns the re-render that brings `ratio`.
  const nudgedRef = useRef<{ from: number; ratio: number } | null>(null)

  const restore = (drag: SplitDragState): void => {
    drag.previousChild.style.flexGrow = String(ratio)
    drag.nextChild.style.flexGrow = String(1 - ratio)
  }

  const sliderProps = usePointerDragCommit({
    axis,
    onDragStart: (event) => {
      const handle = event.currentTarget
      const container = handle.parentElement
      const previousChild = handle.previousElementSibling
      const nextChild = handle.nextElementSibling
      if (container === null || !isSplitChild(previousChild) || !isSplitChild(nextChild)) {
        return false
      }
      const box = container.getBoundingClientRect()
      const extent = axis === 'horizontal' ? box.width : box.height
      if (extent <= 0) return false
      dragRef.current = { extent, previousChild, nextChild, latestRatio: ratio }
      return true
    },
    onDragFrame: (deltaPx) => {
      const drag = dragRef.current
      if (drag === null) return
      const next = clampSplitRatio(ratio + deltaPx / drag.extent)
      drag.latestRatio = next
      drag.previousChild.style.flexGrow = String(next)
      drag.nextChild.style.flexGrow = String(1 - next)
    },
    onDragCommit: () => {
      const drag = dragRef.current
      dragRef.current = null
      if (drag === null) return
      if (drag.latestRatio === ratio) restore(drag)
      else onCommit(drag.latestRatio)
    },
    onDragCancel: () => {
      const drag = dragRef.current
      dragRef.current = null
      if (drag !== null) restore(drag)
    },
    onReset: () => onCommit(SPLIT_DEFAULT_RATIO),
    onKeyNudge: (direction) => {
      const pending = nudgedRef.current
      const base = pending !== null && pending.from === ratio ? pending.ratio : ratio
      const next = clampSplitRatio(base + direction * KEYBOARD_STEP_RATIO)
      nudgedRef.current = { from: ratio, ratio: next }
      onCommit(next)
    },
  })

  return (
    <div
      {...sliderProps}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={SPLIT_MIN_RATIO * 100}
      aria-valuemax={SPLIT_MAX_RATIO * 100}
      aria-label="Resize panes"
      data-testid={`${props.testId}-split-handle`}
      className={cn(
        'relative z-10 shrink-0 bg-canvas ring-offset-background focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden',
        inFlowPointerDragHandleAxisClassName(axis),
      )}
    />
  )
}
