// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-strip-nav-rows.tsx (MIT)
import { type ComponentPropsWithRef, type ReactNode } from 'react'
import { History, Plus } from 'lucide-react'
import { useRouterState } from '@tanstack/react-router'
import { useColumnOverlayPlacement } from '@/components/layout/column-edge-context'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { cn } from '@/lib/utils'
import { useBindingForAction } from '@/stores/settings/keybinding-store'
import { isHistoryPath } from '@/stores/tabs/kinds/history'
import {
  useSystemOverlayActive,
  useSystemTabModalActions,
} from '@/stores/tabs/use-system-tab-modal'
import { type SideTabRowVariant } from './side-tab-row'
import {
  SIDE_STRIP_NAV_TILE_CLASS,
  SIDE_STRIP_SECTION_LABEL_CLASS,
  SIDE_TAB_ACTIVE_CLASS,
  SIDE_TAB_HOVER_CLASS,
  SIDE_TAB_LEADING_CLASS,
  SIDE_TAB_ROW_CLASS,
  SIDE_TAB_TITLE_CLASS,
} from './side-strip-tokens'

/**
 * The strip's nav rows under the top block's controls: Notifications, which
 * opens the notification center as a drawer on the strip's edge, and All
 * tasks, which opens History. Collapsed, both are 32px icon tiles.
 */
export function SideStripNavRows(props: { readonly variant: SideTabRowVariant }): ReactNode {
  return <AllTasksNavRow variant={props.variant} />
}

/**
 * New Task: the button that closes the nav list - after Home
 * expanded, after All tasks on the rail - and does what the header's `+` does.
 * Expanded, a row lined up with the nav rows, its shortcut trailing as All
 * tasks' does; collapsed, a primary 32px tile. Solid primary in every view:
 * the strip always keeps one primary action.
 */
export function SideStripNewTask(props: {
  readonly variant: SideTabRowVariant
  readonly onNewTab: () => void
}): ReactNode {
  const collapsed = props.variant === 'collapsed'
  const placement = useColumnOverlayPlacement('top')
  const chord = useBindingForAction('epic.new')
  const shortcut = chord === null ? null : formatChordForDisplay(chord)
  const tooltip = shortcut === null ? NEW_TASK_LABEL : `${NEW_TASK_LABEL} (${shortcut})`
  const content = (
    <>
      <Plus aria-hidden className={cn(SIDE_TAB_LEADING_CLASS, collapsed && 'me-0', 'shrink-0')} />
      {collapsed ? null : (
        <>
          <span
            data-testid="side-strip-new-task-label"
            className={cn(SIDE_TAB_TITLE_CLASS, 'min-w-0 flex-1 truncate text-left')}
          >
            {NEW_TASK_LABEL}
          </span>
          {shortcut === null ? null : (
            <span className={cn('shrink-0 text-ui-xs', 'font-normal text-primary-foreground/70')}>
              {shortcut}
            </span>
          )}
        </>
      )}
    </>
  )
  return (
    <TooltipWrapper
      label={collapsed ? tooltip : null}
      side={placement?.side ?? 'right'}
      sideOffset={6}
      align={placement?.align}
    >
      <Button
        type="button"
        size={collapsed ? 'nav-tile' : 'nav-row'}
        // Non-editable chrome, dimmed while a layout session is live (4.2).
        data-layout-passive
        data-testid="side-strip-new-task"
        aria-label={collapsed ? NEW_TASK_LABEL : undefined}
        onClick={props.onNewTab}
        className={cn(collapsed ? 'self-center' : 'w-full', '[-webkit-app-region:no-drag]')}
      >
        {content}
      </Button>
    </TooltipWrapper>
  )
}

const NEW_TASK_LABEL = 'New Task'

/** "Tasks" and the task count, above the task rows (expanded only). */
export function SideStripTasksLabel(props: { readonly count: number }): ReactNode {
  return (
    <div
      data-testid="side-strip-tasks-label"
      className={cn(SIDE_STRIP_SECTION_LABEL_CLASS, 'flex items-center text-muted-foreground')}
    >
      <span className="min-w-0 flex-1">Tasks</span>
      <span className="tabular-nums">{props.count}</span>
    </div>
  )
}

/** A nav row's element: the expanded row, or the collapsed 32px tile. */
export function NavRowButton(
  props: ComponentPropsWithRef<'button'> & {
    readonly variant: SideTabRowVariant
    readonly active: boolean
  },
): ReactNode {
  const { variant, active, className, ...buttonProps } = props
  const collapsed = variant === 'collapsed'
  return (
    <button
      type="button"
      data-layout-passive
      data-active={active}
      {...buttonProps}
      className={cn(
        'relative flex shrink-0 items-center text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:text-foreground [-webkit-app-region:no-drag]',
        collapsed
          ? cn(SIDE_STRIP_NAV_TILE_CLASS, 'justify-center self-center')
          : cn(SIDE_TAB_ROW_CLASS, 'w-full'),
        SIDE_TAB_HOVER_CLASS,
        active && cn(SIDE_TAB_ACTIVE_CLASS, 'text-foreground'),
        className,
      )}
    />
  )
}

/** Opens History, the same action as the header's `HistoryButton`. */
function AllTasksNavRow(props: { readonly variant: SideTabRowVariant }): ReactNode {
  const collapsed = props.variant === 'collapsed'
  const placement = useColumnOverlayPlacement('top')
  const { openHistory } = useSystemTabModalActions()
  const historyOverlayActive = useSystemOverlayActive('history')
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const active = isHistoryPath(pathname) || historyOverlayActive
  const chord = useBindingForAction('app.history.open')
  const shortcut = chord === null ? null : formatChordForDisplay(chord)
  const tooltip = shortcut === null ? 'All tasks' : `All tasks (${shortcut})`
  return (
    <TooltipWrapper
      label={collapsed ? tooltip : null}
      side={placement?.side ?? 'right'}
      sideOffset={6}
      align={placement?.align}
    >
      <NavRowButton
        variant={props.variant}
        active={active}
        aria-label="All tasks"
        aria-haspopup="dialog"
        aria-expanded={active}
        data-testid="side-strip-all-tasks"
        onClick={openHistory}
      >
        <History className={cn(SIDE_TAB_LEADING_CLASS, collapsed && 'me-0', 'shrink-0')} />
        {collapsed ? null : (
          <>
            <span className={cn(SIDE_TAB_TITLE_CLASS, 'min-w-0 flex-1 truncate text-left')}>
              All tasks
            </span>
            {shortcut === null ? null : (
              <span className="shrink-0 text-ui-xs text-muted-foreground">{shortcut}</span>
            )}
          </>
        )}
      </NavRowButton>
    </TooltipWrapper>
  )
}
