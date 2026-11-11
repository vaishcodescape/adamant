import { type ReactNode } from 'react'
import { LogOut } from 'lucide-react'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsRow } from '@/components/settings/settings-row'
import { ACCOUNT } from '@/components/settings/panels/account-settings.definitions'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAuthSignOutMutation, useSession } from '@/hooks/api/use-auth-status'
import { showsAccountEmail } from '@/lib/auth/account-identity'
import { cn } from '@/lib/utils'
import { useSettingsDensity } from '@/providers/settings-density-context'

const PROVIDER_LABEL: Readonly<Record<string, string>> = {
  github: 'GitHub',
  google: 'Google',
}

function apiHost(apiUrl: string): string {
  try {
    return new URL(apiUrl).host
  } catch {
    return apiUrl
  }
}

/**
 * Settings ▸ Account: who is signed in, how the session
 * is held, and the way out. Everything shown comes from main's auth status;
 * the token itself never crosses the bridge.
 */
export function AccountSettingsPanel(): ReactNode {
  const session = useSession()
  const signOut = useAuthSignOutMutation()
  const compact = useSettingsDensity() === 'compact'
  const signedIn = session.status === 'signed-in' ? session : null
  const user = signedIn?.user ?? null
  const demo = signedIn?.source === 'demo'

  return (
    <SettingsPanelShell
      title={ACCOUNT.page.label}
      description={ACCOUNT.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <SettingsGroup
          group={ACCOUNT.definitions.identity}
          showTitle
          tone="default"
          dataTestId="settings-account-identity"
          fill={false}
        >
          <SettingsRow
            row={ACCOUNT.definitions.user}
            status={
              user === null
                ? 'Not signed in.'
                : showsAccountEmail(user)
                  ? (user.email ?? undefined)
                  : undefined
            }
            control={
              user === null ? null : (
                <span
                  className="font-medium text-foreground select-text"
                  data-testid="settings-account-username"
                >
                  {user.name}
                </span>
              )
            }
          />
          <SettingsRow
            row={ACCOUNT.definitions.providers}
            status={
              demo
                ? 'The sample session is not linked to a provider.'
                : 'How this account signs in to the Adamant API.'
            }
            control={
              user === null || user.providers.length === 0 ? (
                <span className="text-ui-sm text-muted-foreground">None</span>
              ) : (
                <span className="flex flex-wrap justify-end gap-1.5">
                  {user.providers.map((provider) => (
                    <Badge key={provider} variant="outline">
                      {PROVIDER_LABEL[provider] ?? provider}
                    </Badge>
                  ))}
                </span>
              )
            }
          />
        </SettingsGroup>

        <SettingsGroup
          group={ACCOUNT.definitions.session}
          showTitle
          tone="default"
          dataTestId="settings-account-session"
          fill={false}
        >
          <SettingsRow
            row={ACCOUNT.definitions.sessionKind}
            status={
              demo
                ? 'Sample data, kept in this window. Nothing here reaches the Adamant API.'
                : signedIn === null
                  ? 'No session.'
                  : `Live, through the Adamant API at ${apiHost(signedIn.apiUrl)}.`
            }
            control={
              signedIn === null ? null : (
                <Badge variant={demo ? 'muted' : 'secondary'}>{demo ? 'Sample' : 'Live'}</Badge>
              )
            }
          />
          {/* A sentence, not a control: there is nothing to reveal or copy. */}
          {demo ? null : <SettingsRow row={ACCOUNT.definitions.token} control={null} />}
          <SettingsRow
            row={ACCOUNT.definitions.signOut}
            status={
              demo
                ? 'Leaves the sample session and returns to the sign-in page.'
                : ACCOUNT.definitions.signOut.description
            }
            control={
              <Button
                variant="destructive"
                size="sm"
                disabled={signOut.isPending || signedIn === null}
                onClick={() => signOut.mutate()}
                data-testid="settings-account-sign-out"
              >
                {signOut.isPending ? (
                  <AgentSpinningDots
                    className={undefined}
                    testId="settings-account-sign-out-spinner"
                    variant={undefined}
                  />
                ) : (
                  <LogOut />
                )}
                Sign out
              </Button>
            }
          />
        </SettingsGroup>
      </div>
    </SettingsPanelShell>
  )
}
