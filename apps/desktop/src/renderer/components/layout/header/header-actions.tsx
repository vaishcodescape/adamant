import { type ReactNode } from 'react'
import { ResourceMonitorPopover } from '@/components/resources/resource-monitor-popover'
import { AdamantStatusSegment } from '@/components/status/adamant-status-segment'
import { StatusBarUsageCluster } from '@/components/usage/status-bar-usage-cluster'
import { GhostRegionPicture } from '@/components/layout-editor/ghost-region'
import { LayoutRegionContextMenu } from '@/components/layout-editor/region-quick-verbs'
import { useLayoutRegion } from '@/components/layout-editor/use-layout-region'
import { useStripReadingRegions } from '@/components/layout/header/use-strip-reading-regions'
import { useRegionDensity, useRegionShown } from '@/lib/layout-overrides'
import { resolveReadingDensity } from '@/lib/layout/reading-density'
import { cn } from '@/lib/utils'
import { type StripReadingPlacement } from '@/components/layout/tabs/side-strip/side-strip-tokens'

/**
 * The readings placed in the tab strip, drawn before History. A strip has no
 * side, so both sit here whatever their saved sides say. When both are shown
 * and both resolve to Compact they share one group.
 */
export function HeaderBarCluster(): ReactNode {
  const regions = useStripReadingRegions()
  const usageShown = useRegionShown('usageLimits')
  const resourceShown = useRegionShown('resourceMonitor')
  const usageCompact =
    resolveReadingDensity(useRegionDensity('usageLimits'), 'top-strip') === 'compact'
  const resourceCompact =
    resolveReadingDensity(useRegionDensity('resourceMonitor'), 'top-strip') === 'compact'
  const activityButton =
    regions.length === 2 && usageShown && resourceShown && usageCompact && resourceCompact
  const drawn = regions.map((region) =>
    region === 'usageLimits' ? (
      <HeaderUsageRegion key={region} placement="top-strip" />
    ) : (
      <HeaderResourceRegion key={region} placement="top-strip" />
    ),
  )
  if (!activityButton) return drawn
  return (
    <div
      role="group"
      aria-label="Activity"
      data-testid="activity-button"
      className="inline-flex items-center gap-px"
    >
      {drawn[0]}
      <span aria-hidden className="h-3.5 w-px shrink-0 bg-border" />
      {drawn[1]}
    </div>
  )
}

/**
 * The usage reading, wherever the arrangement parked it: the compact gauge that opens the
 * usage panel.
 */
export function HeaderUsageRegion(props: { readonly placement: StripReadingPlacement }): ReactNode {
  const shown = useRegionShown('usageLimits')
  const { ref, editing } = useLayoutRegion({
    regionId: 'usageLimits',
    instanceId: null,
  })
  return (
    <LayoutRegionContextMenu regionId="usageLimits">
      <span
        ref={ref}
        data-reading-placement={props.placement}
        className={cn(editing ? 'inline-flex items-center gap-2 empty:hidden' : 'contents')}
      >
        {shown ? (
          <StatusBarUsageCluster placement={props.placement} />
        ) : (
          <GhostRegionPicture regionId="usageLimits" />
        )}
      </span>
    </LayoutRegionContextMenu>
  )
}

/**
 * The resource readout and the API reading, in the header or the side strip when the
 * arrangement puts them there. This mount owns `app.resources.open` while it is drawn: the
 * status bar draws the monitor only while the reading lives there, so the two never both mount.
 */
export function HeaderResourceRegion(props: {
  readonly placement: StripReadingPlacement
}): ReactNode {
  const shown = useRegionShown('resourceMonitor')
  const { ref, editing } = useLayoutRegion({
    regionId: 'resourceMonitor',
    instanceId: null,
  })
  return (
    <LayoutRegionContextMenu regionId="resourceMonitor">
      <span
        ref={ref}
        data-reading-placement={props.placement}
        className={cn(editing ? 'inline-flex items-center gap-2 empty:hidden' : 'contents')}
      >
        {shown ? (
          <>
            {props.placement === 'side-strip-collapsed' ? null : <AdamantStatusSegment />}
            <ResourceMonitorPopover placement={props.placement} />
          </>
        ) : (
          <GhostRegionPicture regionId="resourceMonitor" />
        )}
      </span>
    </LayoutRegionContextMenu>
  )
}
