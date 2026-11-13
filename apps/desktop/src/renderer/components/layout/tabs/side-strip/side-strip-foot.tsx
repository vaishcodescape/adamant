import { type ReactNode } from 'react'
import { HeaderResourceRegion, HeaderUsageRegion } from '@/components/layout/header/header-actions'
import { useStripReadingRegions } from '@/components/layout/header/use-strip-reading-regions'
import { cn } from '@/lib/utils'
import { type SideTabRowVariant } from './side-tab-row'
import { SIDE_STRIP_FOOT_CLASS } from './side-strip-tokens'

export function SideStripFoot(props: { readonly variant: SideTabRowVariant }): ReactNode {
  const collapsed = props.variant === 'collapsed'
  const placement = collapsed ? 'side-strip-collapsed' : 'side-strip'
  const regions = useStripReadingRegions()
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
    </div>
  )
}
