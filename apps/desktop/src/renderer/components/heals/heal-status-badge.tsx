import { type ReactNode } from 'react'
import { type RunStatus } from '@adamant/desktop-contract'
import { HEAL_STATUS_LABEL, HEAL_TONE_CLASS, healTone } from '@/components/heals/heal-status'
import { LivePulse } from '@/components/ui/live-pulse'
import { cn } from '@/lib/utils'

/** One status badge for every surface: the role colour, and a live pulse while a heal works. */
export function HealStatusBadge(props: {
  readonly status: RunStatus
  readonly className: string | undefined
}): ReactNode {
  const tone = healTone(props.status)
  return (
    <span
      data-slot="heal-status-badge"
      data-status={props.status}
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-ui-xs font-medium whitespace-nowrap',
        HEAL_TONE_CLASS[tone],
        props.className,
      )}
    >
      {tone === 'working' ? (
        <LivePulse size="xs" tone="active" ariaLabel="In progress" className={undefined} />
      ) : (
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
      )}
      {HEAL_STATUS_LABEL[props.status]}
    </span>
  )
}
