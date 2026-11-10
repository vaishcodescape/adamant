// Ported from traycer clients/gui-app/src/components/layout/status-bar/app-status-bar.tsx (MIT).
// The strip, its two clusters and their placement are Traycer's. What fills them differs: the
// usage cluster's provider readings arrive with Providers (P2d), so its slot is reserved and
// empty; the resource readout's place holds Adamant's API and worker segment slot. Host scoping
// is gone with hosts (dropped).
import { Fragment, type ReactNode } from 'react'
import { AdamantStatusSegment } from '@/components/status/adamant-status-segment'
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
    <AdamantStatusSegment {...{ [STATUS_BAR_MENU_EXEMPT_ATTRIBUTE]: '' }} />
  ) : null

  const usage = (
    // Reserved even when it holds nothing, so nothing beside it shifts into
    // place when provider readings land.
    <span data-testid="status-bar-rate-limit-slot" className="flex min-w-0 items-center gap-1">
      {rateLimitsEnabled ? null : null}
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
