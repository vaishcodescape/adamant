// The sidebar a workspace opens onto: Changes over Files, each one foldable, with a
// divider between them. Another rail icon still replaces this with that panel alone.
import { useRef, type ReactNode, type RefObject } from 'react'
import { ChevronRight } from 'lucide-react'
import { type WorkspaceFolder } from '@adamant/desktop-contract'
import {
  inFlowPointerDragHandleAxisClassName,
  usePointerDragCommit,
} from '@/components/epic-canvas/canvas/use-pointer-drag-commit'
import { SidebarResizeHandle } from '@/components/workspace-shell/shell-sidebar'
import { shellPanelDomId } from '@/components/workspace-shell/shell-types'
import {
  ChangesPanel,
  ChangesPanelActions,
  ChangesPanelSummary,
} from '@/components/workspace/changes-panel'
import { FilesPanel, FilesPanelActions } from '@/components/workspace/files-panel'
import { type WorkspaceActions } from '@/components/workspace/use-workspace-actions'
import { WORKSPACE_PANEL_META } from '@/components/workspace/workspace-panels'
import { cn } from '@/lib/utils'
import {
  clampNavigatorRatio,
  NAVIGATOR_DEFAULT_RATIO,
  NAVIGATOR_MAX_RATIO,
  NAVIGATOR_MIN_RATIO,
  NAVIGATOR_PANEL_IDS,
  type NavigatorPanelId,
} from '@/stores/workspace-view/workspace-navigator'
import {
  workspacePaneKind,
  workspacePaneTarget,
  type WorkspacePaneId,
} from '@/stores/workspace-view/workspace-panes'
import { useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

const KEYBOARD_STEP = 0.04

interface WorkspaceNavigatorProps {
  readonly scopeId: string
  readonly workspaceKey: string
  readonly folder: WorkspaceFolder
  readonly actions: WorkspaceActions
  readonly activePane: WorkspacePaneId
  readonly searchRef: RefObject<HTMLInputElement | null>
}

/** Changes and Files in one sidebar. The rail's width handle is the one every sidebar uses. */
export function WorkspaceNavigator(props: WorkspaceNavigatorProps): ReactNode {
  const collapsed = useWorkspaceViewStore((state) => state.navigatorCollapsed)
  const ratio = useWorkspaceViewStore((state) => state.navigatorRatio)
  const width = useWorkspaceViewStore((state) => state.sidebarWidth)
  const open = NAVIGATOR_PANEL_IDS.filter((id) => !collapsed.includes(id))
  const both = open.length === 2
  return (
    <>
      <aside
        id={shellPanelDomId(props.scopeId, 'navigator')}
        role="tabpanel"
        aria-label="Changes and files"
        data-testid="workspace-navigator"
        data-shell-sidebar=""
        style={{ width }}
        className="flex h-full min-h-0 max-w-[45%] shrink-0 flex-col overflow-hidden border-t border-canvas-border/70 bg-canvas"
      >
        {NAVIGATOR_PANEL_IDS.map((id, index) => (
          <NavigatorSection
            key={id}
            {...props}
            section={id}
            index={index}
            collapsed={collapsed.includes(id)}
            both={both}
            changesRatio={ratio}
          />
        ))}
      </aside>
      <SidebarResizeHandle testId="workspace" width={width} />
    </>
  )
}

function NavigatorSection(
  props: WorkspaceNavigatorProps & {
    readonly section: NavigatorPanelId
    readonly index: number
    readonly collapsed: boolean
    readonly both: boolean
    /** Changes' share of the pair. Files takes what is left. */
    readonly changesRatio: number
  },
): ReactNode {
  const { section, collapsed, both } = props
  const share = section === 'changes' ? props.changesRatio : 1 - props.changesRatio
  const toggle = useWorkspaceViewStore((state) => state.toggleNavigatorSection)
  const setRatio = useWorkspaceViewStore((state) => state.setNavigatorRatio)
  const meta = WORKSPACE_PANEL_META[section]
  const bodyId = `${props.scopeId}-navigator-${section}`
  return (
    <>
      {both && props.index === 1 ? (
        <NavigatorSplit testId="workspace" ratio={props.changesRatio} onCommit={setRatio} />
      ) : null}
      <section
        data-split-child={both ? '' : undefined}
        data-testid={`workspace-navigator-${section}`}
        data-collapsed={collapsed ? 'true' : 'false'}
        className={cn(
          'flex min-h-0 flex-col',
          both ? 'min-h-0' : collapsed ? 'shrink-0' : 'min-h-0 flex-1',
          !both && props.index > 0 && 'border-t border-border/60',
        )}
        style={both ? { flexGrow: share, flexBasis: 0, flexShrink: 1 } : undefined}
      >
        <div className="@container flex h-9 shrink-0 items-center justify-between gap-2 px-3">
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={collapsed ? undefined : bodyId}
            data-testid={`workspace-navigator-toggle-${section}`}
            onClick={() => toggle(section)}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left',
              'focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden',
            )}
          >
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground/80 transition-transform',
                !collapsed && 'rotate-90',
              )}
            />
            <meta.icon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground/80 @max-[14rem]:hidden"
            />
            <span className="truncate text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
              {meta.title}
            </span>
          </button>
          {section === 'changes' ? <ChangesPanelSummary folderPath={props.folder.path} /> : null}
          <div className="-mr-1.5 flex shrink-0 items-center gap-0.5">
            {section === 'changes' ? (
              <ChangesPanelActions folderPath={props.folder.path} actions={props.actions} />
            ) : (
              <FilesPanelActions folderPath={props.folder.path} />
            )}
          </div>
        </div>
        {collapsed ? null : (
          <div id={bodyId} className="flex min-h-0 flex-1 flex-col">
            <SectionBody {...props} section={section} />
          </div>
        )}
      </section>
    </>
  )
}

function SectionBody(
  props: WorkspaceNavigatorProps & { readonly section: NavigatorPanelId },
): ReactNode {
  const activeKind = workspacePaneKind(props.activePane)
  const activeTarget = workspacePaneTarget(props.activePane)
  if (props.section === 'changes') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        <ChangesPanel folderPath={props.folder.path} actions={props.actions} />
      </div>
    )
  }
  return (
    <FilesPanel
      workspaceKey={props.workspaceKey}
      folderPath={props.folder.path}
      actions={props.actions}
      searchRef={props.searchRef}
      activePath={activeKind === 'file' ? activeTarget : null}
    />
  )
}

interface SplitDrag {
  readonly extent: number
  readonly changes: HTMLElement
  readonly files: HTMLElement
  latestRatio: number
}

function isSplitChild(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.dataset.splitChild !== undefined
}

/**
 * The divider between Changes and Files. While it is dragged no React state changes:
 * it writes `flex-grow` each frame and commits the ratio on release. Double-click
 * restores the default share.
 */
function NavigatorSplit(props: {
  readonly testId: string
  readonly ratio: number
  readonly onCommit: (ratio: number) => void
}): ReactNode {
  const { ratio, onCommit } = props
  const dragRef = useRef<SplitDrag | null>(null)
  const nudgedRef = useRef<{ from: number; ratio: number } | null>(null)

  const restore = (drag: SplitDrag): void => {
    drag.changes.style.flexGrow = String(ratio)
    drag.files.style.flexGrow = String(1 - ratio)
  }

  const sliderProps = usePointerDragCommit({
    axis: 'vertical',
    onDragStart: (event) => {
      const handle = event.currentTarget
      const changes = handle.previousElementSibling
      const files = handle.nextElementSibling
      if (!isSplitChild(changes) || !isSplitChild(files)) return false
      const extent = changes.getBoundingClientRect().height + files.getBoundingClientRect().height
      if (extent <= 0) return false
      dragRef.current = { extent, changes, files, latestRatio: ratio }
      return true
    },
    onDragFrame: (deltaPx) => {
      const drag = dragRef.current
      if (drag === null) return
      const next = clampNavigatorRatio(ratio + deltaPx / drag.extent)
      drag.latestRatio = next
      drag.changes.style.flexGrow = String(next)
      drag.files.style.flexGrow = String(1 - next)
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
    onReset: () => onCommit(NAVIGATOR_DEFAULT_RATIO),
    onKeyNudge: (direction) => {
      const pending = nudgedRef.current
      const base = pending !== null && pending.from === ratio ? pending.ratio : ratio
      const next = clampNavigatorRatio(base + direction * KEYBOARD_STEP)
      nudgedRef.current = { from: ratio, ratio: next }
      onCommit(next)
    },
  })

  return (
    <div
      {...sliderProps}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={NAVIGATOR_MIN_RATIO * 100}
      aria-valuemax={NAVIGATOR_MAX_RATIO * 100}
      aria-label="Resize Changes and Files"
      data-testid={`${props.testId}-navigator-split`}
      className={cn(
        'relative z-10 shrink-0 bg-canvas ring-offset-background focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden',
        inFlowPointerDragHandleAxisClassName('vertical'),
      )}
    />
  )
}
