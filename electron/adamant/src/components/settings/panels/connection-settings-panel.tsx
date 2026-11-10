import { type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsRow } from '@/components/settings/settings-row'
import { CONNECTION } from '@/components/settings/panels/connection-settings.definitions'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { LivePulse } from '@/components/ui/live-pulse'
import { useActivityPulseStore } from '@/hooks/api/use-activity'
import { useApiHealthQuery } from '@/hooks/api/use-app'
import { useAuthStatusQuery, useSession } from '@/hooks/api/use-auth-status'
import { useRelativeTimestamp } from '@/lib/relative-time'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { cn } from '@/lib/utils'

/**
 * Settings ▸ Connection, in Traycer's grammar: the API origin (fixed for the
 * life of the process, so it is shown rather than edited), a health check, and
 * when the activity stream last said anything.
 */
export function ConnectionSettingsPanel(): ReactNode {
  const auth = useAuthStatusQuery()
  const health = useApiHealthQuery()
  const compact = useSettingsDensity() === 'compact'
  const origin = auth.data?.apiUrl ?? null

  return (
    <SettingsPanelShell
      title={CONNECTION.page.label}
      description={CONNECTION.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <SettingsGroup
          group={CONNECTION.definitions.api}
          showTitle
          tone="default"
          dataTestId="settings-connection-api"
          fill={false}
        >
          <SettingsRow
            row={CONNECTION.definitions.origin}
            control={
              <code
                className="rounded-sm bg-foreground/5 px-1.5 py-0.5 text-code-sm text-foreground select-text"
                data-testid="settings-connection-origin"
              >
                {origin ?? '…'}
              </code>
            }
          />
          <SettingsRow
            row={CONNECTION.definitions.health}
            status={<HealthStatus />}
            control={
              <Button
                variant="outline"
                size="sm"
                // Unchanged label while it runs; the dots say it is running.
                disabled={health.isFetching}
                onClick={() => void health.refetch()}
                data-testid="settings-connection-check"
              >
                {health.isFetching ? (
                  <AgentSpinningDots
                    className={undefined}
                    testId="settings-connection-check-spinner"
                    variant={undefined}
                  />
                ) : (
                  <RefreshCw />
                )}
                Check
              </Button>
            }
          />
          <SettingsRow
            row={CONNECTION.definitions.activity}
            status={<LastActivityStatus />}
            control={null}
          />
        </SettingsGroup>
      </div>
    </SettingsPanelShell>
  )
}

/** The health check's sentence: latency when it answered, the error when it did not. */
function HealthStatus(): ReactNode {
  const health = useApiHealthQuery()
  if (health.isPending) return 'Checking…'
  if (health.isError) {
    return <span className="text-destructive">{health.error.message}</span>
  }
  const { ok, latencyMs, error, checkedAt } = health.data
  if (!ok) {
    return (
      <span className="text-destructive" data-testid="settings-connection-health-error">
        {error ?? 'The API did not answer.'}
      </span>
    )
  }
  return (
    <span className="flex items-center gap-2" data-testid="settings-connection-health-ok">
      <LivePulse size="xs" tone="active" ariaLabel="Answering" className={undefined} />
      <span>
        Answering in <span className="font-medium text-foreground tabular-nums">{latencyMs}ms</span>
        <CheckedAgo checkedAt={checkedAt} />
      </span>
    </span>
  )
}

function CheckedAgo(props: { readonly checkedAt: string }): ReactNode {
  const ago = useRelativeTimestamp(Date.parse(props.checkedAt))
  return <span className="text-muted-foreground"> · checked {ago}</span>
}

/** When GET /activity last delivered an event to this window. */
function LastActivityStatus(): ReactNode {
  const session = useSession()
  const lastEventAt = useActivityPulseStore((state) => state.lastEventAt)
  const count = useActivityPulseStore((state) => state.count)
  if (session.status === 'signed-in' && session.source === 'demo') {
    return 'The sample session replays a recorded feed; there is no live stream.'
  }
  if (lastEventAt === null) {
    return 'Nothing yet in this session. Events arrive when a heal starts or moves.'
  }
  return <LastActivityAge lastEventAt={lastEventAt} count={count} />
}

function LastActivityAge(props: {
  readonly lastEventAt: string
  readonly count: number
}): ReactNode {
  const ago = useRelativeTimestamp(Date.parse(props.lastEventAt))
  return (
    <span data-testid="settings-connection-last-activity">
      <span className="font-medium text-foreground">{ago}</span>
      <span className="text-muted-foreground tabular-nums">
        {' '}
        · {props.count} {props.count === 1 ? 'event' : 'events'} this session
      </span>
    </span>
  )
}
