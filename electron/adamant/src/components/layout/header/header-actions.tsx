// Ported from traycer clients/gui-app/src/components/layout/header/header-actions.tsx (MIT). The
// account menu, sign-in button, rate-limit icon and notification centre belonged to Traycer's
// host session and its clouds. Adamant shows who is signed in, a settings button and sign-out,
// and parks the same two readings the status bar does when they are placed up here.
import { type ReactNode } from 'react'
import { Bell, Settings } from 'lucide-react'
import { AdamantStatusSegment } from '@/components/status/adamant-status-segment'
import { GhostRegionPicture } from '@/components/layout-editor/ghost-region'
import { LayoutRegionContextMenu } from '@/components/layout-editor/region-quick-verbs'
import { useLayoutRegion } from '@/components/layout-editor/use-layout-region'
import { useStripReadingRegions } from '@/components/layout/header/use-strip-reading-regions'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useSession } from '@/hooks/api/use-auth-status'
import { signOutOfSession } from '@/lib/commands/actions/sign-out'
import { useRegionDensity, useRegionShown } from '@/lib/layout-overrides'
import { resolveReadingDensity } from '@/lib/layout/reading-density'
import { cn } from '@/lib/utils'
import { type StripReadingPlacement } from '@/components/layout/tabs/side-strip/side-strip-tokens'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'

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
 * The usage reading, wherever the arrangement parked it. Real provider windows
 * arrive with each CLI's login (P2d); until then the slot says so.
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
          <span className="text-ui-xs text-muted-foreground">No reading yet</span>
        ) : (
          <GhostRegionPicture regionId="usageLimits" />
        )}
      </span>
    </LayoutRegionContextMenu>
  )
}

/** The API readout, in the header or the side strip when the arrangement puts it there. */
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
        {shown ? <AdamantStatusSegment /> : <GhostRegionPicture regionId="resourceMonitor" />}
      </span>
    </LayoutRegionContextMenu>
  )
}

/** A bell with nowhere to open yet. The notification centre is a later pass. */
export function HeaderNotificationsBell(): ReactNode {
  return (
    <TooltipWrapper label="Notifications" side="bottom" sideOffset={6} align={undefined}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Notifications"
        className="text-muted-foreground"
      >
        <Bell />
      </Button>
    </TooltipWrapper>
  )
}

export interface HeaderIdentityProps {
  readonly showAppSettings: boolean
  /** Kept so the host-loading header can still name the slot. Sign-out needs no dialog. */
  readonly hostsSignOutConfirm: boolean
}

export function HeaderIdentity(props: HeaderIdentityProps): ReactNode {
  const session = useSession()
  if (session.status !== 'signed-in') return null
  return (
    <div className="flex shrink-0 items-center gap-1">
      {props.showAppSettings ? (
        <TooltipWrapper label="Settings" side="bottom" sideOffset={6} align={undefined}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Settings"
            onClick={() => {
              getSystemTabModalApi()?.openSettings({
                section: null,
                resetToGeneral: true,
                tab: null,
              })
            }}
          >
            <Settings />
          </Button>
        </TooltipWrapper>
      ) : null}
      <span className="max-w-32 truncate text-ui-xs text-muted-foreground">
        {session.user.username}
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={() => void signOutOfSession()}>
        Sign out
      </Button>
    </div>
  )
}
