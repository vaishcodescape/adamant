// Ported from traycer clients/gui-app/src/components/settings/panels/general-settings-panel.tsx
// (MIT), pruned to the Agents group. Chat and composer, agent roles, feedback, auto-archive,
// bots and "Clear local data" belong to features that are not ported.
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsGroup } from '@/components/settings/settings-group'
import { PreventSleepSettingsSection } from '@/components/settings/prevent-sleep-settings-section'
import { WorktreeBranchPrefixSection } from '@/components/settings/worktree-branch-prefix-section'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { cn } from '@/lib/utils'
import { GENERAL } from '@/components/settings/panels/general-settings.definitions'

export function GeneralSettingsPanel() {
  const compact = useSettingsDensity() === 'compact'

  return (
    <SettingsPanelShell
      title={GENERAL.page.label}
      description={GENERAL.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        {/* One group for everything about running agents. Prevent sleep is
          gated inside its own component (the browser preview has no power
          bridge), and the other two rows are drawn in every shell, so the card
          is never empty. */}
        <SettingsGroup
          group={GENERAL.definitions.agents}
          showTitle
          tone="default"
          dataTestId="settings-general-agents"
          fill={false}
        >
          <PreventSleepSettingsSection />
          {/* No control: where heals run is not a choice this app offers. */}
          <SettingsRow row={GENERAL.definitions.whenYouQuit} control={null} />
          <WorktreeBranchPrefixSection />
        </SettingsGroup>
      </div>
    </SettingsPanelShell>
  )
}
