import { useRef, type ReactNode } from 'react'
import { type LucideIcon } from 'lucide-react'
import {
  GROUND_RESIZE_HANDLE_LINE_CLASS,
  pointerDragHandleAxisClassName,
  usePointerDragCommit,
} from '@/components/epic-canvas/canvas/use-pointer-drag-commit'
import { shellPanelDomId } from '@/components/workspace-shell/shell-types'
import { cn } from '@/lib/utils'
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clampSidebarWidth,
  useWorkspaceViewStore,
} from '@/stores/workspace-view/workspace-view-store'

interface ShellSidebarProps {
  /** The surface's `useId`, which scopes the id the rail's tab points at. */
  readonly scopeId: string
  /** Prefix for test ids, e.g. `heal` gives `heal-sidebar`. */
  readonly testId: string
  readonly panel: string
  readonly title: string
  readonly icon: LucideIcon
  /** The header's right-hand reading: the totals of what the panel lists. Null for none. */
  readonly summary: ReactNode
  /** The header's own buttons, after the summary. Null for none. */
  readonly actions: ReactNode
  /**
   * True for a panel that is a plain list: the sidebar scrolls it. False for a panel that lays
   * out its own height (a search box over a scrolling tree).
   */
  readonly scrolls: boolean
  /** False for a panel that draws its own header (the terminal and browser lists do). */
  readonly header: boolean
  readonly children: ReactNode
}

// The sidebar never takes more than this share of the surface, however wide it was dragged.
const MAX_SHARE = 0.45
const KEYBOARD_STEP = 16

/**
 * The panel the rail has open: a header over the panel's body, and the edge that resizes it.
 * The width is one number for every surface on the shell, so a heal and a workspace line up.
 */
export function ShellSidebar(props: ShellSidebarProps): ReactNode {
  const { panel, testId } = props
  const Icon = props.icon
  const width = useWorkspaceViewStore((state) => state.sidebarWidth)
  return (
    <>
      <aside
        id={shellPanelDomId(props.scopeId, panel)}
        role="tabpanel"
        aria-label={props.title}
        data-testid={`${testId}-sidebar`}
        data-panel={panel}
        data-shell-sidebar=""
        style={{ width }}
        className="flex h-full min-h-0 max-w-[45%] shrink-0 flex-col overflow-hidden border-t border-canvas-border/70 bg-canvas"
      >
        {props.header ? (
          <div className="@container flex h-9 shrink-0 items-center justify-between gap-2 px-3">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Icon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground/80 @max-[14rem]:hidden"
              />
              <p className="truncate text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
                {props.title}
              </p>
            </div>
            {props.summary}
            {/* Icon buttons carry their own padding, so they sit a step into the header's. */}
            {props.actions === null ? null : (
              <div className="-mr-1.5 flex shrink-0 items-center gap-0.5">{props.actions}</div>
            )}
          </div>
        ) : null}
        {props.scrolls ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">{props.children}</div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">{props.children}</div>
        )}
      </aside>
      <SidebarResizeHandle testId={testId} width={width} />
    </>
  )
}

interface SidebarDrag {
  readonly sidebar: HTMLElement
  readonly startWidth: number
  readonly maxWidth: number
  /** The inline width as it was, put back if the drag is cancelled. */
  readonly initialStyleWidth: string
  latestWidth: number
}

function isSidebar(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.dataset.shellSidebar !== undefined
}

/**
 * The sidebar's right edge. While it is dragged no React state changes: it writes the width on
 * the sidebar each frame and commits once on release. Double-click goes back to the default
 * width; the arrow keys move it a step.
 */
export function SidebarResizeHandle(props: {
  readonly testId: string
  readonly width: number
}): ReactNode {
  const { width } = props
  const setSidebarWidth = useWorkspaceViewStore((state) => state.setSidebarWidth)
  const dragRef = useRef<SidebarDrag | null>(null)

  const sliderProps = usePointerDragCommit({
    axis: 'horizontal',
    onDragStart: (event) => {
      const handle = event.currentTarget
      const sidebar = handle.previousElementSibling
      const container = handle.parentElement
      if (!isSidebar(sidebar) || container === null) return false
      const containerWidth = container.getBoundingClientRect().width
      if (containerWidth <= 0) return false
      const startWidth = sidebar.getBoundingClientRect().width
      dragRef.current = {
        sidebar,
        startWidth,
        maxWidth: Math.max(
          SIDEBAR_MIN_WIDTH,
          Math.min(SIDEBAR_MAX_WIDTH, containerWidth * MAX_SHARE),
        ),
        initialStyleWidth: sidebar.style.width,
        latestWidth: startWidth,
      }
      return true
    },
    onDragFrame: (deltaPx) => {
      const drag = dragRef.current
      if (drag === null) return
      const next = Math.min(drag.maxWidth, Math.max(SIDEBAR_MIN_WIDTH, drag.startWidth + deltaPx))
      drag.latestWidth = next
      drag.sidebar.style.width = `${String(next)}px`
    },
    onDragCommit: () => {
      const drag = dragRef.current
      dragRef.current = null
      if (drag === null) return
      const committed = clampSidebarWidth(drag.latestWidth)
      // React owns the inline width again; a commit that changes nothing would not repaint it.
      drag.sidebar.style.width = `${String(committed)}px`
      setSidebarWidth(committed)
    },
    onDragCancel: () => {
      const drag = dragRef.current
      dragRef.current = null
      if (drag !== null) drag.sidebar.style.width = drag.initialStyleWidth
    },
    onReset: () => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH),
    onKeyNudge: (direction) => {
      // From the store, not this render: a held arrow key outruns the re-render.
      const current = useWorkspaceViewStore.getState().sidebarWidth
      setSidebarWidth(current + direction * KEYBOARD_STEP)
    },
  })

  return (
    <div
      {...sliderProps}
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-label="Resize sidebar"
      data-testid={`${props.testId}-sidebar-resize`}
      className={cn(
        'relative z-10 shrink-0 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden',
        pointerDragHandleAxisClassName('horizontal'),
        GROUND_RESIZE_HANDLE_LINE_CLASS,
        'w-0',
      )}
    />
  )
}
