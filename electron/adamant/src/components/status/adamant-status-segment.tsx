import { type ComponentProps, type ReactNode } from 'react'
import { Server } from 'lucide-react'
import { useAuthStatusQuery } from '@/hooks/api/use-auth-status'
import { useApiHealthQuery } from '@/hooks/api/use-app'
import { cn } from '@/lib/utils'

/**
 * Adamant's segment in the status bar, in the place Traycer's resource readout takes and with
 * its anatomy (icon, then a short reading): which API this window talks to and whether it is
 * answering. P2a fills in the worker's heartbeat and the last event's age.
 */
export function AdamantStatusSegment(props: ComponentProps<'span'>): ReactNode {
  const { className, ...rest } = props
  const auth = useAuthStatusQuery()
  const health = useApiHealthQuery()
  const origin = auth.data?.apiUrl ?? null
  const host = origin === null ? 'api' : new URL(origin).host
  const ok = health.data?.ok ?? null
  const tone =
    ok === true ? 'text-muted-foreground' : ok === false ? 'text-destructive' : 'text-muted-foreground/70'
  const label =
    ok === null ? 'checking' : ok ? `${health.data?.latencyMs ?? 0}ms` : 'unreachable'
  return (
    <span
      data-testid="status-bar-adamant-segment"
      className={cn('flex shrink-0 items-center gap-1.5', tone, className)}
      {...rest}
    >
      <Server className="size-3" aria-hidden />
      <span>{host}</span>
      <span aria-hidden>·</span>
      <span>{label}</span>
    </span>
  )
}
