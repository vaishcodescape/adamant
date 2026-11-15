import { useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { History } from 'lucide-react'
import { type RunStatus } from '@adamant/desktop-contract'
import { useRunsQuery } from '@/hooks/api/use-runs'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { HealKindBadge, HealStatusBadge } from '@/components/heals/heal-status-badge'
import { healTone } from '@/components/heals/heal-status'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { useCompactRelativeTime } from '@/lib/relative-time'

type HistoryScope = 'all' | 'tasks' | 'messages'

const SCOPES: ReadonlyArray<{ readonly value: HistoryScope; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'tasks', label: 'Tasks' },
  { value: 'messages', label: 'Messages' },
]

/** Messages are the heals waiting on a person's reply; every other heal is a task. */
function inScope(status: RunStatus, scope: HistoryScope): boolean {
  if (scope === 'all') return true
  const waiting = healTone(status) === 'attention'
  return scope === 'messages' ? waiting : !waiting
}

const EMPTY_TEXT: Readonly<Record<HistoryScope, string>> = {
  all: "No heals yet. Adamant starts one when a watched repository's CI turns red.",
  tasks: 'No heals are in progress or finished.',
  messages: 'No heal is waiting on you.',
}

/**
 * All heals, newest first, under a scope bar (All, Tasks, Messages). A plain list until the history
 * page lands (P2a) with search and sticky repository groups; opening a row opens that heal's tab.
 */
export function HistorySurface(): ReactNode {
  const runs = useRunsQuery()
  const order = useHealDirectoryStore((state) => state.order)
  const heals = useHealDirectoryStore((state) => state.heals)
  const navigate = useNavigate()
  const [scope, setScope] = useState<HistoryScope>('all')

  const idsIn = (value: HistoryScope) =>
    order.filter((runId) => {
      const heal = heals[runId]
      return heal !== undefined && inScope(heal.status, value)
    })
  const visible = idsIn(scope)
  const counts: Readonly<Record<HistoryScope, number>> = {
    all: order.length,
    tasks: idsIn('tasks').length,
    messages: idsIn('messages').length,
  }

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
      <Tabs
        value={scope}
        onValueChange={(value) => {
          const next = SCOPES.find((entry) => entry.value === value)
          if (next !== undefined) setScope(next.value)
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="shrink-0 px-4 py-2">
          <TabsList
            variant="scope"
            size="scope"
            aria-label="History scope"
            indicatorIndex={SCOPES.findIndex((entry) => entry.value === scope)}
          >
            {SCOPES.map((entry) => (
              <TabsTrigger key={entry.value} value={entry.value} variant="scope">
                {entry.label}
                {entry.value === 'all' ? null : (
                  <span className="text-muted-foreground tabular-nums">{counts[entry.value]}</span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value={scope} className="min-h-0 overflow-y-auto p-2">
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
            <p className="px-2 py-6 text-center text-ui-sm text-destructive">
              {runs.error.message}
            </p>
          ) : null}
          {runs.isSuccess && visible.length === 0 ? (
            <p className="px-2 py-10 text-center text-ui-sm text-muted-foreground">
              {EMPTY_TEXT[scope]}
            </p>
          ) : null}
          <ul className="flex flex-col gap-0.5">
            {visible.map((runId) => {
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
        </TabsContent>
      </Tabs>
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
