import { type ComponentProps, type ReactNode } from 'react'
import { Server } from 'lucide-react'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useAuthStatusQuery } from '@/hooks/api/use-auth-status'
import { useApiHealthQuery } from '@/hooks/api/use-app'
import { cn } from '@/lib/utils'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'

/**
 * Adamant's segment in the status bar, with the anatomy of the resource readout (icon, then a
 * short reading): which API this window talks to and whether it is answering. It opens
 * Settings ▸ Connection, where the address and the last check are.
 */
export function AdamantStatusSegment(props: ComponentProps<'button'>): ReactNode {
  const { className, ...rest } = props
  const auth = useAuthStatusQuery()
  const health = useApiHealthQuery()
  const origin = auth.data?.apiUrl ?? null
  const host = origin === null ? 'api' : apiHost(origin)
  const ok = health.data?.ok ?? null
  const tone =
    ok === true
      ? 'text-muted-foreground hover:text-foreground'
      : ok === false
        ? 'text-destructive'
        : 'text-muted-foreground/70 hover:text-foreground'
  const label = ok === null ? 'checking' : ok ? `${health.data?.latencyMs ?? 0}ms` : 'unreachable'
  const tooltip =
    ok === false
      ? (health.data?.error ?? 'The Adamant API is not answering.')
      : 'The Adamant API this window talks to. Open Connection settings.'
  return (
    <TooltipWrapper
      label={<span className="block max-w-xs text-ui-xs">{tooltip}</span>}
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <button
        type="button"
        data-testid="status-bar-adamant-segment"
        aria-label={`Adamant API ${host}: ${label}. Open Connection settings.`}
        {...rest}
        onClick={() => {
          getSystemTabModalApi()?.openSettings({
            section: 'connection',
            resetToGeneral: false,
            tab: null,
          })
        }}
        className={cn(
          'inline-flex h-6 shrink-0 items-center gap-1.5 px-2 transition-colors hover:bg-foreground/5',
          'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
          tone,
          className,
        )}
      >
        <Server className="size-3 shrink-0" aria-hidden />
        <span>{host}</span>
        <span aria-hidden className="opacity-60">
          ·
        </span>
        <span className="tabular-nums">{label}</span>
      </button>
    </TooltipWrapper>
  )
}

function apiHost(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}
