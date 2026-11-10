// Ported from traycer clients/gui-app/src/components/layout/status-bar/status-bar-visibility-menu.tsx
// (MIT). Per-provider switches arrive with Providers (P2d); the door into the layout editor is
// gone with the editor.
import { Fragment, type MouseEvent, type ReactNode } from 'react'
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { useRegionShown } from '@/lib/layout-overrides'
import {
  BAR_REGION_IDS,
  barPlacement,
  withBarHost,
  type BarRegionId,
} from '@/lib/layout/layout-arrangement'
import { useLayoutStore } from '@/stores/layout/layout-store'

/**
 * Marks a subtree the status bar's own right-click menu must not claim. The bar
 * is one strip of small controls that own their own menus and pointer
 * behaviour, and a menu anchored on the whole bar would otherwise swallow theirs.
 */
export const STATUS_BAR_MENU_EXEMPT_ATTRIBUTE = 'data-status-bar-menu-exempt'

const REGION_NAMES: Readonly<Record<BarRegionId, string>> = {
  usageLimits: 'Usage limits',
  resourceMonitor: 'Adamant status',
}

interface StatusBarVisibilityMenuProps {
  /** The readings the bar is DRAWING, in the order it draws them. */
  readonly regions: ReadonlyArray<BarRegionId>
  /** The bar itself - the region a right-click opens this menu over. */
  readonly children: ReactNode
}

/**
 * The status bar's quick-visibility menu: what each segment shows, without a
 * trip to Settings. Every item writes the layout store, so this is a second
 * view onto those values, never a second place they live.
 */
export function StatusBarVisibilityMenu(props: StatusBarVisibilityMenuProps): ReactNode {
  const shown: Readonly<Record<BarRegionId, boolean>> = {
    usageLimits: useRegionShown('usageLimits'),
    resourceMonitor: useRegionShown('resourceMonitor'),
  }
  const setArrangement = useLayoutStore((state) => state.setArrangement)
  const setRegionValues = useLayoutStore((state) => state.setRegionValues)

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={(event: MouseEvent<HTMLElement>) => {
          if (
            event.target instanceof Element &&
            event.target.closest(`[${STATUS_BAR_MENU_EXEMPT_ATTRIBUTE}]`) !== null
          ) {
            event.preventDefault()
          }
        }}
      >
        {props.children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {props.regions.map((regionId) => (
          <Fragment key={regionId}>
            <ContextMenuCheckboxItem
              checked={shown[regionId]}
              onCheckedChange={(checked) => {
                setRegionValues(regionId, { shown: checked ? 'shown' : 'hidden' })
              }}
            >
              {REGION_NAMES[regionId]}
            </ContextMenuCheckboxItem>
          </Fragment>
        ))}
        {props.regions.length > 0 ? <ContextMenuSeparator /> : null}
        <ContextMenuItem
          onSelect={() => {
            const arrangement = useLayoutStore.getState().arrangement
            setArrangement(
              BAR_REGION_IDS.reduce(
                (current, region) =>
                  barPlacement(current, region).host === 'status-bar'
                    ? withBarHost(current, region, 'header')
                    : current,
                arrangement,
              ),
            )
          }}
        >
          Move to tab strip
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
