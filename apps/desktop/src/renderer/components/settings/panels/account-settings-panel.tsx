import { type ReactNode, useState } from 'react'
import { LogOut, Trash2 } from 'lucide-react'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsRow } from '@/components/settings/settings-row'
import { ACCOUNT } from '@/components/settings/panels/account-settings.definitions'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import { Input } from '@/components/ui/input'
import {
  useAuthSignOutMutation,
  useDeleteAccountMutation,
  useSession,
} from '@/hooks/api/use-auth-status'
import { accountGithubLogin, showsAccountEmail } from '@/lib/auth/account-identity'
import { cn } from '@/lib/utils'
import { useSettingsDensity } from '@/providers/settings-density-context'

const PROVIDER_LABEL: Readonly<Record<string, string>> = {
  github: 'GitHub',
  google: 'Google',
}

/**
 * Settings ▸ Account: who is signed in, how the session
 * is held, and the way out. Everything shown comes from main's auth status;
 * the token itself never crosses the bridge.
 */
export function AccountSettingsPanel(): ReactNode {
  const session = useSession()
  const signOut = useAuthSignOutMutation()
  const deleteAccount = useDeleteAccountMutation()
  const compact = useSettingsDensity() === 'compact'
  const signedIn = session.status === 'signed-in' ? session : null
  const user = signedIn?.user ?? null
  const githubLogin = user === null ? null : accountGithubLogin(user)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [typedLogin, setTypedLogin] = useState('')
  const loginMatches =
    githubLogin !== null && typedLogin.trim().toLowerCase() === githubLogin.toLowerCase()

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
            status="How this account signs in to the Adamant API."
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
              signedIn === null
                ? 'No session.'
                : 'Live, through the Adamant API. Its address is in Connection settings.'
            }
            control={signedIn === null ? null : <Badge variant="secondary">Live</Badge>}
          />
          {/* A sentence, not a control: there is nothing to reveal or copy. */}
          <SettingsRow row={ACCOUNT.definitions.token} control={null} />
          <SettingsRow
            row={ACCOUNT.definitions.signOut}
            status={ACCOUNT.definitions.signOut.description}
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

        <SettingsGroup
          group={ACCOUNT.definitions.data}
          showTitle
          tone="default"
          dataTestId="settings-account-data"
          fill={false}
        >
          <SettingsRow
            row={ACCOUNT.definitions.deleteAccount}
            status={ACCOUNT.definitions.deleteAccount.description}
            control={
              <Button
                variant="destructive"
                size="sm"
                disabled={signedIn === null || deleteAccount.isPending}
                onClick={() => {
                  setTypedLogin('')
                  deleteAccount.reset()
                  setConfirmingDelete(true)
                }}
                data-testid="settings-account-delete"
              >
                <Trash2 />
                Delete account
              </Button>
            }
          />
        </SettingsGroup>
      </div>
      <ConfirmDestructiveDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title="Delete this account?"
        description={
          githubLogin === null
            ? 'This account has no GitHub username, so it cannot be deleted from here.'
            : `Type your GitHub username, ${githubLogin}, to delete this account. Prompts, model output, usage, and provider keys Adamant stored for it are removed.`
        }
        cascadeSummary={null}
        actionLabel="Delete account"
        isPending={deleteAccount.isPending}
        blockedReason={
          githubLogin === null
            ? 'Sign in with GitHub before deleting this account.'
            : loginMatches
              ? null
              : ''
        }
        onConfirm={() => {
          if (!loginMatches || githubLogin === null) return
          deleteAccount.mutate(githubLogin, {
            onSuccess: () => setConfirmingDelete(false),
          })
        }}
      >
        {githubLogin === null ? null : (
          <div className="px-5 pb-5">
            <label
              className="flex flex-col gap-1.5 text-ui-sm"
              htmlFor="settings-account-delete-login"
            >
              <span className="text-muted-foreground">GitHub username</span>
              <Input
                id="settings-account-delete-login"
                size="sm"
                font="mono"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={typedLogin}
                disabled={deleteAccount.isPending}
                onChange={(event) => setTypedLogin(event.target.value)}
                data-testid="settings-account-delete-login"
              />
            </label>
            {deleteAccount.isError ? (
              <p
                className="pt-2 text-ui-sm text-destructive"
                data-testid="settings-account-delete-error"
              >
                {deleteAccount.error instanceof Error
                  ? deleteAccount.error.message
                  : 'The account could not be deleted.'}
              </p>
            ) : null}
          </div>
        )}
      </ConfirmDestructiveDialog>
    </SettingsPanelShell>
  )
}
