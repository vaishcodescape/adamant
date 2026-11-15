import { type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { History } from 'lucide-react'
import { useRunsQuery } from '@/hooks/api/use-runs'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { HealKindBadge, HealStatusBadge } from '@/components/heals/heal-status-badge'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { useCompactRelativeTime } from '@/lib/relative-time'

/**
 * All heals, newest first. A plain list until the history page lands (P2a) with search, sticky
 * repository groups and the scope bar; opening a row opens that heal's tab.
 */
export function HistorySurface(): ReactNode {
  const runs = useRunsQuery()
  const order = useHealDirectoryStore((state) => state.order)
  const heals = useHealDirectoryStore((state) => state.heals)
  const navigate = useNavigate()
  return (
    <div
      data-testid="history-surface"
      className="flex h-full min-h-0 w-full flex-1 flex-col bg-canvas text-canvas-foreground"
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-4">
        <History className="size-4 text-muted-foreground" aria-hidden />
        <h1 className="text-ui-sm font-medium">All heals</h1>
        <span className="text-ui-xs text-muted-foreground tabular-nums">{order.length}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {runs.isPending ? (
          <div className="flex h-24 items-center justify-center">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          </div>
        ) : null}
        {runs.isError ? (
          <p className="px-2 py-6 text-center text-ui-sm text-destructive">{runs.error.message}</p>
        ) : null}
        {runs.isSuccess && order.length === 0 ? (
          <p className="px-2 py-10 text-center text-ui-sm text-muted-foreground">
            No heals yet. Adamant starts one when a watched repository's CI turns red.
          </p>
        ) : null}
        <ul className="flex flex-col gap-0.5">
          {order.map((runId) => {
            const heal = heals[runId]
            if (heal === undefined) return null
            return (
              <li key={runId}>
                <button
                  type="button"
                  onClick={() => navigateToTabIntent(navigate, healTabIntent(runId), undefined)}
                  className="flex h-9 w-full items-center gap-3 rounded-md px-2 text-left text-ui-sm transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 active:press-scrim"
                >
                  <span className="min-w-0 flex-1 truncate">{heal.title}</span>
                  <HealKindBadge kind={heal.kind} className={undefined} />
                  <HealStatusBadge status={heal.status} className={undefined} />
                  <HealAge createdAt={heal.createdAt} />
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

/** A reserved-width timestamp, so the badges beside it line up down the list. */
function HealAge(props: { readonly createdAt: string }): ReactNode {
  const age = useCompactRelativeTime(Date.parse(props.createdAt))
  return (
    <span className="w-16 shrink-0 text-right text-ui-xs text-muted-foreground tabular-nums">
      {age}
    </span>
  )
}
