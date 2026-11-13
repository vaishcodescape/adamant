import { type ReactNode } from 'react'
import { BellRing, ExternalLink } from 'lucide-react'
import { NOTIFICATIONS } from '@/components/settings/panels/notifications-settings.definitions'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  useNotificationSystemSettingsMutation,
  useNotificationTestMutation,
} from '@/hooks/api/use-notify'
import { useSettingsAvailabilityContext } from '@/hooks/settings/use-settings-availability-context'
import {
  HEAL_NOTIFICATION_KINDS,
  type HealNotificationKind,
} from '@/lib/notifications/heal-notifications'
import { type SettingsRowDefinition } from '@/lib/settings-search/settings-definitions'
import { cn } from '@/lib/utils'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { useNotificationSettingsStore } from '@/stores/notifications/notification-settings-store'

const KIND_ROWS: Readonly<Record<HealNotificationKind, SettingsRowDefinition>> = {
  review: NOTIFICATIONS.definitions.review,
  failed: NOTIFICATIONS.definitions.failed,
  merged: NOTIFICATIONS.definitions.merged,
}

/**
 * Settings ▸ Notifications: a switch per kind of heal change, whether to notify while the
 * window is in front, a test, and the way to the operating system's own settings. The switches
 * are read by `HealNotificationWatcher` each time the heal list changes.
 */
export function NotificationsSettingsPanel(): ReactNode {
  const compact = useSettingsDensity() === 'compact'
  const availability = useSettingsAvailabilityContext()
  const switches = useNotificationSettingsStore((state) => state.switches)
  const setKindEnabled = useNotificationSettingsStore((state) => state.setKindEnabled)
  const onlyInBackground = useNotificationSettingsStore((state) => state.onlyInBackground)
  const setOnlyInBackground = useNotificationSettingsStore((state) => state.setOnlyInBackground)
  const allOff = HEAL_NOTIFICATION_KINDS.every((kind) => !switches[kind])

  return (
    <SettingsPanelShell
      title={NOTIFICATIONS.page.label}
      description={NOTIFICATIONS.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <SettingsGroup
          group={NOTIFICATIONS.definitions.events}
          showTitle
          tone="default"
          dataTestId="settings-notifications-events"
          fill={false}
        >
          {HEAL_NOTIFICATION_KINDS.map((kind) => (
            <SettingsRow
              key={kind}
              row={KIND_ROWS[kind]}
              control={
                <Switch
                  checked={switches[kind]}
                  onCheckedChange={(value) => setKindEnabled(kind, value)}
                  aria-label={KIND_ROWS[kind].label}
                  data-testid={`settings-notifications-${kind}`}
                />
              }
            />
          ))}
        </SettingsGroup>

        <SettingsGroup
          group={NOTIFICATIONS.definitions.delivery}
          showTitle
          tone="default"
          dataTestId="settings-notifications-delivery"
          fill={false}
        >
          <SettingsRow
            row={NOTIFICATIONS.definitions.onlyInBackground}
            hint={allOff ? 'Every kind above is off, so no notification is sent.' : undefined}
            control={
              <Switch
                checked={onlyInBackground}
                onCheckedChange={setOnlyInBackground}
                aria-label={NOTIFICATIONS.definitions.onlyInBackground.label}
                data-testid="settings-notifications-only-in-background"
              />
            }
          />
          {NOTIFICATIONS.definitions.test.availableWhen(availability) ? (
            <TestNotificationRow />
          ) : null}
          {NOTIFICATIONS.definitions.system.availableWhen(availability) ? (
            <SystemSettingsRow />
          ) : null}
        </SettingsGroup>
      </div>
    </SettingsPanelShell>
  )
}

/** Sends one notification and says what came of it, so a silent system is not a mystery. */
function TestNotificationRow(): ReactNode {
  const test = useNotificationTestMutation()
  const outcome = test.isError
    ? test.error.message
    : test.data === false
      ? 'This system cannot show notifications.'
      : undefined
  return (
    <SettingsRow
      row={NOTIFICATIONS.definitions.test}
      status={
        test.data === true
          ? 'Sent. If nothing appeared, notifications for Adamant are switched off or silenced in your system settings.'
          : undefined
      }
      hint={outcome}
      control={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={test.isPending}
          data-testid="settings-notifications-test"
          onClick={() => test.mutate()}
        >
          {test.isPending ? (
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          ) : (
            <BellRing />
          )}
          Send a test
        </Button>
      }
    />
  )
}

function SystemSettingsRow(): ReactNode {
  const open = useNotificationSystemSettingsMutation()
  const outcome = open.isError
    ? open.error.message
    : open.data === false
      ? 'Adamant cannot open that page on this system. Look for notifications in your desktop’s own settings.'
      : undefined
  return (
    <SettingsRow
      row={NOTIFICATIONS.definitions.system}
      hint={outcome}
      control={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={open.isPending}
          data-testid="settings-notifications-system"
          onClick={() => open.mutate()}
        >
          {open.isPending ? (
            <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          ) : (
            <ExternalLink />
          )}
          Open system settings
        </Button>
      }
    />
  )
}
