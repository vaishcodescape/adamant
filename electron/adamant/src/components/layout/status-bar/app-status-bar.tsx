import { Fragment, type ReactNode } from 'react'
import { ResourceMonitorPopover } from '@/components/resources/resource-monitor-popover'
import { AdamantStatusSegment } from '@/components/status/adamant-status-segment'
import { StatusBarUsageCluster } from '@/components/usage/status-bar-usage-cluster'
import {
  STATUS_BAR_MENU_EXEMPT_ATTRIBUTE,
  StatusBarVisibilityMenu,
} from '@/components/layout/status-bar/status-bar-visibility-menu'
import { useBarPlacements, useRegionShown } from '@/lib/layout-overrides'
import {
  barClusterRegionsAt,
  type BarRegionId,
  type EdgeSide,
} from '@/lib/layout/layout-arrangement'

/**
 * The app's bottom strip: two clusters, one at each end, holding whichever of
 * the usage cluster and the Adamant segment named this bar and that side. It
 * ships with usage on the left and the Adamant segment on the right, and it is
 * on screen for as long as either of the two is still here.
 */
export function AppStatusBar(): ReactNode {
  const rateLimitsEnabled = useRegionShown('usageLimits')
  const resourcesEnabled = useRegionShown('resourceMonitor')
  const drawn = useBarPlacements()
  const stripRegions: ReadonlyArray<BarRegionId> = [
    ...barClusterRegionsAt(drawn, 'status-bar', 'left'),
    ...barClusterRegionsAt(drawn, 'status-bar', 'right'),
  ]

  const resources = resourcesEnabled ? (
    // Exempt from the bar's own right-click menu: both are controls with their own behaviour.
    <span
      {...{ [STATUS_BAR_MENU_EXEMPT_ATTRIBUTE]: '' }}
      className="flex shrink-0 items-center gap-1"
    >
      <AdamantStatusSegment />
      <span aria-hidden className="h-3 w-px shrink-0 bg-border" />
      <ResourceMonitorPopover placement="status-bar" />
    </span>
  ) : null

  const usage = (
    // Reserved even when it holds nothing, so nothing beside it shifts into place when the
    // readings land. Exempt from the bar's own menu: the cluster is a control of its own.
    <span
      data-testid="status-bar-rate-limit-slot"
      {...{ [STATUS_BAR_MENU_EXEMPT_ATTRIBUTE]: '' }}
      className="flex min-w-0 items-center gap-1"
    >
      {rateLimitsEnabled ? <StatusBarUsageCluster placement="status-bar" /> : null}
    </span>
  )

  /**
   * One end of the strip: the readings that named this bar and this side, in
   * the order `barClusterRegionsAt` puts them in.
   */
  const cluster = (side: EdgeSide): ReactNode =>
    barClusterRegionsAt(drawn, 'status-bar', side).map((region) => (
      <Fragment key={region}>{region === 'usageLimits' ? usage : resources}</Fragment>
    ))

  return (
    <StatusBarVisibilityMenu regions={stripRegions}>
      {/*
        Two boxes, not one. The row is exactly `h-6`; the bottom inset is
        ADDITIONAL space under it. Putting `pb-safe-bottom` on an `h-6` box
        would make the padding eat the row instead of extending past it.
      */}
      <div
        data-testid="app-status-bar"
        className="shrink-0 border-t border-border/90 bg-canvas pb-safe-bottom text-canvas-foreground"
      >
        <div className="flex h-6 items-center gap-2 px-2 text-ui-xs tabular-nums">
          {cluster('left')}
          {/* The row's one grower: it holds each cluster against its own edge. */}
          <span className="flex-1" />
          {cluster('right')}
        </div>
      </div>
    </StatusBarVisibilityMenu>
  )
}
