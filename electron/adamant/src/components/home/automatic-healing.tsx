// Home's healing view. Heals are not started by hand: a failed CI or CD workflow on a connected
// repository's default branch starts one on its own (the GitHub webhook, or the minute sync when a
// delivery is missed). What a person does here is watch, and switch a repository's automatic
// healing on or off.
import { type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { type Repository, type RunSummary } from '@adamant/shared'
import { openSettingsSection } from '@/components/home/data/composer-options'
import { healLimitSummary } from '@/components/repositories/heal-limit'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { useDataSource } from '@/hooks/api/use-auth-status'
import { useRepositoryPolicy, useRepositoryPolicyMutation } from '@/hooks/api/use-repository-policy'
import { useRepositoriesQuery, useRunsQuery } from '@/hooks/api/use-runs'
import { bridgeMessage } from '@/lib/api/data-client'
import { navigateToTabIntent, repositoryTabIntent } from '@/lib/tab-navigation'
import { cn } from '@/lib/utils'

const ACTIVE: ReadonlySet<RunSummary['status']> = new Set(['queued', 'running', 'publishing'])
const NEEDS_YOU: ReadonlySet<RunSummary['status']> = new Set(['awaiting_hitl', 'changes_requested'])

export function AutomaticHealing(): ReactNode {
  const repositories = useRepositoriesQuery()
  const runs = useRunsQuery()
  const list = repositories.data ?? []
  return (
    <section
      data-testid="automatic-healing"
      className="flex flex-col overflow-hidden rounded-xl border border-border/70 bg-canvas shadow-sm"
    >
      <div className="flex items-start justify-between gap-3 border-b border-border/60 px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-ui-sm font-medium text-foreground">Automatic healing</h2>
          <p className="text-ui-xs text-pretty text-muted-foreground">
            On a repository that is switched on, a failed CI or CD workflow on its default branch
            starts a heal on its own, up to its daily limit. New repositories start with healing
            off.
          </p>
        </div>
        <Button variant="ghost" size="xs" onClick={() => openSettingsSection('healing')}>
          Limits
        </Button>
      </div>
      {repositories.isPending ? (
        <div className="flex flex-col gap-2 p-4">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-2/3" />
        </div>
      ) : repositories.isError ? (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-ui-xs">
          <p role="alert" className="text-destructive">
            {bridgeMessage(repositories.error, 'Could not load your repositories.')}
          </p>
          <Button variant="outline" size="xs" onClick={() => void repositories.refetch()}>
            Try again
          </Button>
        </div>
      ) : list.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-ui-sm text-muted-foreground">
          <span>No repositories are connected yet. They start with healing off.</span>
          <Button variant="outline" size="xs" onClick={() => openSettingsSection('repositories')}>
            Connect a repository
          </Button>
        </div>
      ) : (
        <ul className="flex flex-col">
          {list.map((repository) => (
            <RepositoryHealingRow
              key={repository.id}
              repository={repository}
              heals={(runs.data ?? []).filter((run) => run.repositoryId === repository.id)}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function RepositoryHealingRow(props: {
  readonly repository: Repository
  readonly heals: readonly RunSummary[]
}): ReactNode {
  const { repository } = props
  const navigate = useNavigate()
  const source = useDataSource()
  const policy = useRepositoryPolicy(repository.id)
  const save = useRepositoryPolicyMutation(repository.id)
  const settings = policy.data
  // The demo has no settings to read; its repositories show as watched.
  const on = settings?.automatic ?? source === 'demo'
  const limited = settings !== undefined && on ? healLimitSummary(settings).reached : null
  const running = props.heals.find((run) => ACTIVE.has(run.status)) ?? null
  const waiting = props.heals.filter((run) => NEEDS_YOU.has(run.status)).length
  const status =
    policy.isError && source === 'live'
      ? bridgeMessage(policy.error, 'Healing settings are unavailable.')
      : waiting > 0
        ? `${waiting} waiting for your review`
        : running !== null
          ? `Healing ${running.sourceSha.slice(0, 7)}`
          : limited !== null
            ? limited
            : on
              ? `Watching ${repository.defaultBranch}`
              : 'Stopped'
  const tone =
    waiting > 0 || limited !== null
      ? 'bg-warning'
      : running
        ? 'animate-pulse bg-info'
        : on
          ? 'bg-success'
          : null
  return (
    <li className="flex min-w-0 items-center gap-3 border-b border-border/40 px-4 py-2.5 last:border-b-0">
      <span
        aria-hidden="true"
        className={cn('size-2 shrink-0 rounded-full', tone ?? 'bg-muted-foreground/50')}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui-sm text-foreground">
          {repository.owner}/{repository.name}
        </span>
        <span
          className={cn(
            'block truncate text-ui-xs',
            policy.isError && source === 'live' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {status}
        </span>
      </span>
      <Switch
        checked={on}
        disabled={settings === undefined || !settings.canManage || save.isPending}
        aria-label={`Automatic healing for ${repository.owner}/${repository.name}`}
        onCheckedChange={(automatic) => settings && save.mutate({ ...settings, automatic })}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Open ${repository.owner}/${repository.name}`}
        onClick={() => navigateToTabIntent(navigate, repositoryTabIntent(repository.id), undefined)}
      >
        <ArrowRight />
      </Button>
    </li>
  )
}
