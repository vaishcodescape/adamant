import { useState, type ReactNode } from 'react'
import { type Repository, type RepositoryHealStatus } from '@adamant/shared'
import { HealLimitStepper, healLimitSummary } from '@/components/repositories/heal-limit'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { HEALING } from '@/components/settings/panels/healing-settings.definitions'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useDataSource } from '@/hooks/api/use-auth-status'
import {
  useRepositoryPolicies,
  useRepositoryPolicyMutation,
  useStopAllHealing,
} from '@/hooks/api/use-repository-policy'
import { useRepositoriesQuery } from '@/hooks/api/use-runs'
import { bridgeMessage } from '@/lib/api/data-client'
import { cn } from '@/lib/utils'
import { useSettingsDensity } from '@/providers/settings-density-context'

const NOT_MANAGER = 'Only the GitHub installation owner or installer can change this repository.'

/**
 * Settings ▸ Healing: one row per connected repository with its switch, its daily limit and how
 * much of it the last 24 hours used, and a way to stop every repository at once.
 */
export function HealingSettingsPanel(): ReactNode {
  const compact = useSettingsDensity() === 'compact'
  const source = useDataSource()
  const policies = useRepositoryPolicies()
  const repositories = useRepositoriesQuery()
  const stopAll = useStopAllHealing()
  const [confirming, setConfirming] = useState(false)
  const byId = new Map((repositories.data ?? []).map((repository) => [repository.id, repository]))
  const statuses = [...(policies.data ?? [])].sort((a, b) =>
    nameOf(byId.get(a.repositoryId), a).localeCompare(nameOf(byId.get(b.repositoryId), b)),
  )
  const healing = statuses.filter((status) => status.automatic && status.canManage).length

  return (
    <SettingsPanelShell
      title={HEALING.page.label}
      description={HEALING.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <p className="text-ui-xs text-pretty text-muted-foreground">
          New repositories start with healing off. A repository that is on heals at most its daily
          limit in any 24 hours; failures past the limit are skipped, not saved for later.
        </p>
        <SettingsGroup
          group={HEALING.definitions.repositories}
          showTitle
          tone="default"
          dataTestId="settings-healing"
          fill={false}
        >
          {source !== 'live' ? (
            <p className="px-3 py-4 text-ui-sm text-muted-foreground">
              Sign in to the Adamant API to manage automatic healing.
            </p>
          ) : policies.isPending ? (
            <div aria-hidden className="flex flex-col gap-2 px-3 py-3">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          ) : policies.isError ? (
            <p role="alert" className="px-3 py-4 text-ui-sm text-destructive">
              {bridgeMessage(policies.error, 'Healing settings are unavailable.')}
            </p>
          ) : statuses.length === 0 ? (
            <p className="px-3 py-4 text-ui-sm text-muted-foreground">
              No repositories are connected yet.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {statuses.map((status) => (
                <HealingRepositoryRow
                  key={status.repositoryId}
                  status={status}
                  repository={byId.get(status.repositoryId)}
                />
              ))}
            </ul>
          )}
          <SettingsRow
            row={HEALING.definitions.stopAll}
            hint={
              stopAll.isError ? bridgeMessage(stopAll.error, 'Could not stop healing.') : undefined
            }
            control={
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={healing === 0 || stopAll.isPending}
                data-testid="settings-healing-stop-all"
                onClick={() => setConfirming(true)}
              >
                Stop all
              </Button>
            }
          />
        </SettingsGroup>
      </div>
      <ConfirmDestructiveDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Stop all automatic healing?"
        description={`Healing switches off on ${healing} ${healing === 1 ? 'repository' : 'repositories'} you manage. Heals already running finish. Switch a repository back on here or in its workspace.`}
        cascadeSummary={null}
        actionLabel="Stop all"
        isPending={stopAll.isPending}
        blockedReason={null}
        onConfirm={() => stopAll.mutate(undefined, { onSettled: () => setConfirming(false) })}
      />
    </SettingsPanelShell>
  )
}

function nameOf(repository: Repository | undefined, status: RepositoryHealStatus): string {
  return repository === undefined ? status.repositoryId : `${repository.owner}/${repository.name}`
}

function HealingRepositoryRow(props: {
  readonly status: RepositoryHealStatus
  readonly repository: Repository | undefined
}): ReactNode {
  const { status } = props
  const save = useRepositoryPolicyMutation(status.repositoryId)
  const name = nameOf(props.repository, status)
  const summary = healLimitSummary(status)
  const disabled = !status.canManage || save.isPending
  const control = (
    <div className="flex shrink-0 items-center gap-3">
      <HealLimitStepper
        value={status.maxHealsPerDay}
        disabled={disabled}
        onChange={(maxHealsPerDay) => save.mutate({ ...status, maxHealsPerDay })}
      />
      <Switch
        checked={status.automatic}
        disabled={disabled}
        aria-label={`Automatic healing for ${name}`}
        onCheckedChange={(automatic) => save.mutate({ ...status, automatic })}
      />
    </div>
  )
  return (
    <li
      data-testid="settings-healing-repository"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-mono text-code-xs">{name}</span>
        <span
          className={cn(
            'text-ui-xs',
            save.isError
              ? 'text-destructive'
              : summary.reached !== null && status.automatic
                ? 'text-warning-foreground'
                : 'text-muted-foreground',
          )}
        >
          {save.isError
            ? bridgeMessage(save.error, 'Could not save.')
            : !status.automatic
              ? `Off. ${summary.usage}`
              : (summary.reached ?? summary.usage)}
        </span>
      </div>
      {status.canManage ? (
        control
      ) : (
        <TooltipWrapper label={NOT_MANAGER} side="top" sideOffset={4} align="end">
          {control}
        </TooltipWrapper>
      )}
    </li>
  )
}
