import { type ReactNode } from 'react'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsRow } from '@/components/settings/settings-row'
import { MERGE_MODE } from '@/components/settings/panels/merge-mode-settings.definitions'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Switch } from '@/components/ui/switch'
import { useSettingsQuery, useSettingsSetAutoMergeMutation } from '@/hooks/api/use-settings'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { cn } from '@/lib/utils'

/**
 * Settings ▸ Merge mode, in Traycer's grammar: one switch bound to the
 * account's `autoMerge` on the API. The load error and the save error are
 * shown in the row, where the switch they explain is.
 */
export function MergeModeSettingsPanel(): ReactNode {
  const settings = useSettingsQuery()
  const setAutoMerge = useSettingsSetAutoMergeMutation()
  const compact = useSettingsDensity() === 'compact'
  const autoMerge = settings.data?.autoMerge ?? false
  const busy = settings.isPending || setAutoMerge.isPending
  const failure = settings.isError
    ? settings.error.message
    : setAutoMerge.isError
      ? setAutoMerge.error.message
      : null

  return (
    <SettingsPanelShell
      title={MERGE_MODE.page.label}
      description={MERGE_MODE.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <SettingsGroup
          group={MERGE_MODE.definitions.merging}
          showTitle
          tone="default"
          dataTestId="settings-merge-mode"
          fill={false}
        >
          <SettingsRow
            row={MERGE_MODE.definitions.autoMerge}
            labelStatus={settings.isSuccess ? (autoMerge ? 'Auto' : 'Manual') : undefined}
            hint={failure ?? undefined}
            control={
              <span className="flex items-center gap-2">
                {busy ? (
                  <AgentSpinningDots
                    className={undefined}
                    testId="settings-merge-mode-spinner"
                    variant={undefined}
                    tone="muted"
                  />
                ) : null}
                <Switch
                  checked={autoMerge}
                  disabled={busy || settings.isError}
                  onCheckedChange={(value) => setAutoMerge.mutate(value)}
                  aria-label="Merge fixes automatically"
                  data-testid="settings-merge-mode-switch"
                />
              </span>
            }
          />
          <SettingsRow row={MERGE_MODE.definitions.guardrails} control={null} />
        </SettingsGroup>
      </div>
    </SettingsPanelShell>
  )
}
