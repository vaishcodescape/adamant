import { useState, type ReactNode } from 'react'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsGroup } from '@/components/settings/settings-group'
import { PreventSleepSettingsSection } from '@/components/settings/prevent-sleep-settings-section'
import { WorktreeBranchPrefixSection } from '@/components/settings/worktree-branch-prefix-section'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import { useLocalAppStateClearMutation } from '@/hooks/api/use-local-app-state'
import { useSettingsAvailabilityContext } from '@/hooks/settings/use-settings-availability-context'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { cn } from '@/lib/utils'
import { GENERAL } from '@/components/settings/panels/general-settings.definitions'

export function GeneralSettingsPanel() {
  const compact = useSettingsDensity() === 'compact'
  const availability = useSettingsAvailabilityContext()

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
        {GENERAL.definitions.dangerZone.availableWhen(availability) ? (
          <SettingsGroup
            group={GENERAL.definitions.dangerZone}
            showTitle
            tone="danger"
            dataTestId="settings-general-danger-zone"
            fill={false}
          >
            <ClearLocalStateRow />
          </SettingsGroup>
        ) : null}
      </div>
    </SettingsPanelShell>
  )
}

/**
 * Clears what this app saved on this computer and reloads the window. Asked for twice, because
 * it cannot be undone and takes custom themes and keybindings with it.
 */
function ClearLocalStateRow(): ReactNode {
  const [confirming, setConfirming] = useState(false)
  const clear = useLocalAppStateClearMutation()
  return (
    <>
      <SettingsRow
        row={GENERAL.definitions.localState}
        hint={clear.isError ? clear.error.message : undefined}
        control={
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={clear.isPending}
            data-testid="settings-general-clear-local-state"
            onClick={() => setConfirming(true)}
          >
            {clear.isPending ? (
              <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
            ) : null}
            Clear local app state
          </Button>
        }
      />
      <ConfirmDestructiveDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Clear local app state?"
        description="Open tabs, layout, settings, custom themes, keybindings and read marks on this computer are reset, and the window reloads. You stay signed in. This cannot be undone."
        cascadeSummary={null}
        actionLabel="Clear and reload"
        isPending={clear.isPending}
        blockedReason={null}
        onConfirm={() => clear.mutate()}
      />
    </>
  )
}
