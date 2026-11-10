import { type ReactNode } from 'react'
import { useSession } from '@/hooks/api/use-auth-status'
import { SurfacePlaceholder } from '@/components/surfaces/surface-placeholder'
import { Kbd } from '@/components/ui/kbd'
import { modLabel } from '@/lib/keybindings/platform'

function greeting(now: Date): string {
  const hour = now.getHours()
  if (hour < 5) return 'Still up'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

/** Home until the start page lands: the greeting, and the two shortcuts that work today. */
export function HomePlaceholder(): ReactNode {
  const session = useSession()
  const name = session.status === 'signed-in' ? session.user.username : null
  return (
    <SurfacePlaceholder
      title={name === null ? greeting(new Date()) : `${greeting(new Date())}, ${name}`}
      note="Start page lands in P2a: what should Adamant fix, current heals, and the terminal."
    >
      <div className="flex items-center gap-4 text-ui-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Kbd>{modLabel()}</Kbd>
          <Kbd>K</Kbd>
          Command palette
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>{modLabel()}</Kbd>
          <Kbd>Y</Kbd>
          All heals
        </span>
      </div>
    </SurfacePlaceholder>
  )
}
