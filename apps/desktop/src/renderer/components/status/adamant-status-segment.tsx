import { type ComponentProps, type ReactNode } from 'react'
import { Server } from 'lucide-react'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { CONNECTION_WORD } from '@/components/auth/user-profile-card'
import { useApiHealthQuery } from '@/hooks/api/use-app'
import { cn } from '@/lib/utils'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'

/**
 * Adamant's segment in the status bar, with the anatomy of the resource readout (icon, then a
 * short reading): Connected or Offline. It opens Settings ▸ Connection, the one place the
 * server's address and the last check are shown.
 */
export function AdamantStatusSegment(props: ComponentProps<'button'>): ReactNode {
  const { className, ...rest } = props
  const health = useApiHealthQuery()
  const ok = health.data?.ok ?? null
  const tone =
    ok === true
      ? 'text-muted-foreground hover:text-foreground'
      : ok === false
        ? 'text-destructive'
        : 'text-muted-foreground/70 hover:text-foreground'
  const label = CONNECTION_WORD[ok === null ? 'unknown' : ok ? 'ok' : 'down']
  const tooltip =
    ok === false
      ? "Adamant's server is not answering. Open Connection settings."
      : 'Open Connection settings.'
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
        aria-label={`Adamant: ${label}. Open Connection settings.`}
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
        <span data-testid="status-bar-connection">{label}</span>
      </button>
    </TooltipWrapper>
  )
}
