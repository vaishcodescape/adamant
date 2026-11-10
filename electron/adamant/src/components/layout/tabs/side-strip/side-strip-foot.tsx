// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-strip-foot.tsx (MIT).
// Hosts, the update button and the phone shell are dropped. The foot is the readings parked in
// the strip, and who is signed in.
import { type ReactNode } from 'react'
import { HeaderResourceRegion, HeaderUsageRegion } from '@/components/layout/header/header-actions'
import { useStripReadingRegions } from '@/components/layout/header/use-strip-reading-regions'
import { useSession } from '@/hooks/api/use-auth-status'
import { signOutOfSession } from '@/lib/commands/actions/sign-out'
import { cn } from '@/lib/utils'
import { type SideTabRowVariant } from './side-tab-row'
import { SIDE_STRIP_ACCOUNT_ROW_CLASS, SIDE_STRIP_FOOT_CLASS } from './side-strip-tokens'

export function SideStripFoot(props: { readonly variant: SideTabRowVariant }): ReactNode {
  const collapsed = props.variant === 'collapsed'
  const placement = collapsed ? 'side-strip-collapsed' : 'side-strip'
  const regions = useStripReadingRegions()
  const session = useSession()
  const name = session.status === 'signed-in' ? session.user.username : null
  return (
    <div
      className={cn(
        'mt-auto flex shrink-0',
        collapsed ? 'flex-col items-center' : 'flex-col',
        SIDE_STRIP_FOOT_CLASS,
      )}
    >
      {regions.map((id) =>
        id === 'usageLimits' ? (
          <HeaderUsageRegion key={id} placement={placement} />
        ) : (
          <HeaderResourceRegion key={id} placement={placement} />
        ),
      )}
      {name === null ? null : (
        <button
          type="button"
          className={cn(
            SIDE_STRIP_ACCOUNT_ROW_CLASS,
            'flex items-center text-start text-ui-xs text-muted-foreground [-webkit-app-region:no-drag]',
            collapsed && 'w-10 justify-center',
          )}
          aria-label={`Sign out ${name}`}
          onClick={() => void signOutOfSession()}
        >
          {collapsed ? name.slice(0, 1).toUpperCase() : name}
        </button>
      )}
    </div>
  )
}
