import { type ReactNode } from 'react'
import { Hourglass } from 'lucide-react'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsGroup } from '@/components/settings/settings-group'
import {
  NOTIFICATIONS,
  PROVIDERS,
  SHELL,
  WORKTREES,
} from '@/components/settings/panels/upcoming-settings.definitions'
import { type SettingsGroupDefinition } from '@/lib/settings-search/settings-definitions'

/**
 * A section whose page arrives with a later ticket: the same shell and card as
 * every other page, holding one sentence about what will be here and which
 * ticket brings it. The content comes from the section's definitions, so the
 * card a search result lands on is the card that is drawn.
 */
function UpcomingSettingsPanel(props: {
  readonly title: string
  readonly description: string
  readonly group: SettingsGroupDefinition
  readonly ticket: string
  readonly testId: string
}): ReactNode {
  return (
    <SettingsPanelShell
      title={props.title}
      description={props.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <SettingsGroup
        group={props.group}
        showTitle
        tone="default"
        dataTestId={props.testId}
        fill={false}
      >
        <div className="flex items-start gap-3 px-5 py-4">
          <Hourglass className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 space-y-1">
            <p className="font-medium text-foreground">Lands in {props.ticket}</p>
            <p className="max-w-[72ch] text-ui-sm text-pretty text-muted-foreground">
              {props.group.description}
            </p>
          </div>
        </div>
      </SettingsGroup>
    </SettingsPanelShell>
  )
}

export function ProvidersSettingsPanel(): ReactNode {
  return (
    <UpcomingSettingsPanel
      title={PROVIDERS.page.label}
      description={PROVIDERS.page.description}
      group={PROVIDERS.definitions.upcoming}
      ticket="P2d"
      testId="settings-providers-upcoming"
    />
  )
}

export function ShellSettingsPanel(): ReactNode {
  return (
    <UpcomingSettingsPanel
      title={SHELL.page.label}
      description={SHELL.page.description}
      group={SHELL.definitions.upcoming}
      ticket="P2c"
      testId="settings-shell-upcoming"
    />
  )
}

export function WorktreesSettingsPanel(): ReactNode {
  return (
    <UpcomingSettingsPanel
      title={WORKTREES.page.label}
      description={WORKTREES.page.description}
      group={WORKTREES.definitions.upcoming}
      ticket="P2d"
      testId="settings-worktrees-upcoming"
    />
  )
}

export function NotificationsSettingsPanel(): ReactNode {
  return (
    <UpcomingSettingsPanel
      title={NOTIFICATIONS.page.label}
      description={NOTIFICATIONS.page.description}
      group={NOTIFICATIONS.definitions.upcoming}
      ticket="P2e"
      testId="settings-notifications-upcoming"
    />
  )
}
