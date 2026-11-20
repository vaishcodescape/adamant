// Settings ▸ Providers ▸ Accounts: the Terminal account the CLI is signed in to on its own, and
// the accounts Adamant signs in separately so one provider can run on several subscriptions.
// Signing in happens in the CLI itself (browser or device code). Cursor has no Terminal account:
// it runs only on an API key added here, which heals on the Adamant API use as well.
// Main keeps every credential; this page only sees who an account is and how its sign-in is going.
import { useState, type ReactNode } from 'react'
import { ExternalLink, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { type ProviderId, type ProviderProfile } from '@adamant/desktop-contract'
import { AccountDot } from '@/components/providers/provider-account-switch'
import { PROVIDERS } from '@/components/settings/panels/providers-settings.definitions'
import { SettingsGroup } from '@/components/settings/settings-group'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  providerAccounts,
  selectedAccount,
  useProviderProfileAction,
  useProviderProfilesQuery,
} from '@/hooks/api/use-provider-profiles'
import { PROVIDER_META } from '@/lib/providers/provider-meta'
import { cn } from '@/lib/utils'

export function ProviderAccountsGroup(props: {
  readonly providerId: ProviderId
  readonly installed: boolean
}): ReactNode {
  const { providerId } = props
  const profiles = useProviderProfilesQuery()
  const accounts = providerAccounts(profiles.data, providerId)
  const current = selectedAccount(profiles.data, providerId)

  return (
    <SettingsGroup
      group={PROVIDERS.definitions.accounts}
      showTitle
      tone="default"
      dataTestId="settings-provider-accounts"
      fill={false}
    >
      {profiles.isError ? (
        <p role="alert" className="px-5 py-4 text-ui-sm text-destructive">
          {profiles.error.message}
        </p>
      ) : null}
      {accounts.map((account) => (
        <AccountRow
          key={account.id ?? 'terminal'}
          account={account}
          inUse={current !== null && current.id === account.id}
        />
      ))}
      <AddAccount providerId={providerId} disabled={!props.installed} />
    </SettingsGroup>
  )
}

function statusBadge(account: ProviderProfile): ReactNode {
  if (account.signIn.state === 'waiting') return <Badge variant="muted">Signing in…</Badge>
  if (account.signedIn === true) return <Badge variant="success">Signed in</Badge>
  if (account.signedIn === false) return <Badge variant="muted">Signed out</Badge>
  return null
}

function AccountRow(props: {
  readonly account: ProviderProfile
  readonly inUse: boolean
}): ReactNode {
  const { account, inUse } = props
  const managed = account.kind === 'managed'
  const select = useProviderProfileAction((bridge, providerId: ProviderId, id: string | null) =>
    bridge.selectProviderProfile(providerId, id),
  )
  const update = useProviderProfileAction((bridge, id: string, enabled: boolean) =>
    bridge.updateProviderProfile(id, { enabled }),
  )
  const signIn = useProviderProfileAction((bridge, id: string) => bridge.signInProviderProfile(id))
  const remove = useProviderProfileAction((bridge, id: string) => bridge.removeProviderProfile(id))
  const [confirming, setConfirming] = useState(false)
  const usable = !managed || (account.enabled && account.signedIn !== false)
  const identity = [account.identity?.email, account.identity?.plan, account.identity?.organization]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' · ')
  const error = select.error ?? update.error ?? signIn.error ?? remove.error

  return (
    <div
      className="flex flex-col gap-3 border-b border-border/40 px-5 py-4 last:border-b-0"
      data-testid={`settings-provider-account-${account.id ?? 'terminal'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium text-foreground">
            <AccountDot color={account.accentColor} />
            <span className="min-w-0 truncate">{account.label}</span>
            {statusBadge(account)}
            {inUse ? <Badge variant="outline">In use</Badge> : null}
          </div>
          <p className="text-ui-sm break-words text-muted-foreground">
            {identity.length > 0
              ? identity
              : managed
                ? account.auth === 'api-key'
                  ? 'Add its API key to use it.'
                  : 'Not signed in yet.'
                : account.providerId === 'openrouter'
                  ? 'Using OPENROUTER_API_KEY from this computer’s environment.'
                  : `Whatever ${PROVIDER_META[account.providerId].binary} is signed in to in your terminal.`}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {inUse ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!usable || select.isPending}
              onClick={() => select.mutate([account.providerId, account.id])}
            >
              Use this account
            </Button>
          )}
          {managed && account.id !== null ? (
            <>
              {account.auth === 'oauth' && account.signIn.state !== 'waiting' ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={signIn.isPending}
                  onClick={() => account.id !== null && signIn.mutate([account.id])}
                >
                  <RefreshCw />
                  {account.signedIn === true ? 'Sign in again' : 'Sign in'}
                </Button>
              ) : null}
              <Switch
                checked={account.enabled}
                disabled={account.signedIn !== true || update.isPending}
                aria-label={`Use ${account.label}`}
                onCheckedChange={(enabled) =>
                  account.id !== null && update.mutate([account.id, enabled])
                }
              />
              {confirming ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={remove.isPending}
                    onClick={() => account.id !== null && remove.mutate([account.id])}
                  >
                    Remove
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirming(false)}
                  >
                    Keep
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${account.label}`}
                  onClick={() => setConfirming(true)}
                >
                  <Trash2 />
                </Button>
              )}
            </>
          ) : null}
        </div>
      </div>
      {managed && account.id !== null ? <SignInProgress account={account} id={account.id} /> : null}
      {error ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {error.message}
        </p>
      ) : null}
    </div>
  )
}

/** What the account's sign-in needs from the user right now, if anything. */
function SignInProgress(props: {
  readonly account: ProviderProfile
  readonly id: string
}): ReactNode {
  const { account, id } = props
  const [code, setCode] = useState('')
  const [key, setKey] = useState('')
  const submit = useProviderProfileAction((bridge, profileId: string, value: string) =>
    bridge.submitProviderSignInCode(profileId, value),
  )
  const cancel = useProviderProfileAction((bridge, profileId: string) =>
    bridge.cancelProviderSignIn(profileId),
  )
  const saveKey = useProviderProfileAction((bridge, profileId: string, value: string) =>
    bridge.setProviderApiKey(profileId, value),
  )
  const box =
    'flex flex-col gap-2 rounded-lg border border-border/60 bg-foreground/3 p-3 text-ui-sm'

  if (account.auth === 'api-key') {
    if (account.signedIn === true && account.providerId !== 'openrouter') return null
    return (
      <form
        className={box}
        onSubmit={(event) => {
          event.preventDefault()
          saveKey.mutate([id, key], { onSuccess: () => setKey('') })
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-muted-foreground">
            {account.providerId === 'openrouter'
              ? 'Create a key at openrouter.ai/settings/keys. It is checked with OpenRouter, then encrypted on this computer. A stored account takes priority over OPENROUTER_API_KEY.'
              : 'A Cursor API key from the Cursor dashboard. It is checked with cursor-agent, then kept encrypted on this computer.'}
          </span>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            placeholder={
              account.providerId === 'openrouter'
                ? account.signedIn
                  ? 'Replace stored key…'
                  : 'sk-or-…'
                : 'key_…'
            }
            aria-label={`${PROVIDER_META[account.providerId].label} API key`}
            onChange={(event) => setKey(event.target.value)}
          />
        </label>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={key.trim().length === 0 || saveKey.isPending}>
            {saveKey.isPending ? 'Checking…' : 'Save key'}
          </Button>
          {saveKey.error ? (
            <span role="alert" className="text-ui-xs text-destructive">
              {saveKey.error.message}
            </span>
          ) : null}
        </div>
      </form>
    )
  }

  if (account.signIn.state === 'failed') {
    return (
      <p role="alert" className="text-ui-xs text-destructive">
        Sign-in did not finish: {account.signIn.message}
      </p>
    )
  }
  if (account.signIn.state !== 'waiting') return null
  const waiting = account.signIn
  const codex = account.providerId === 'codex'
  return (
    <div className={box} data-testid="settings-provider-sign-in">
      <p className="text-muted-foreground">
        {codex
          ? 'Open the sign-in page and enter this code. This finishes on its own once you approve it.'
          : 'Finish signing in in your browser. This finishes on its own once you approve it.'}
      </p>
      {waiting.code !== null ? (
        <code className="w-fit rounded-md bg-foreground/5 px-2 py-1 font-mono text-ui-base tracking-widest text-foreground select-all">
          {waiting.code}
        </code>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {waiting.url !== null ? (
          <Button asChild size="sm" variant="outline">
            <a href={waiting.url} target="_blank" rel="noreferrer">
              <ExternalLink />
              Open sign-in page
            </a>
          </Button>
        ) : (
          <span className="text-ui-xs text-muted-foreground">Starting the sign-in…</span>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={() => cancel.mutate([id])}>
          Cancel
        </Button>
      </div>
      {waiting.acceptsCode ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            submit.mutate([id, code], { onSuccess: () => setCode('') })
          }}
        >
          <Input
            className="max-w-xs"
            autoComplete="off"
            spellCheck={false}
            value={code}
            placeholder="Paste the code from the sign-in page"
            onChange={(event) => setCode(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={code.trim().length === 0 || submit.isPending}>
            Submit code
          </Button>
        </form>
      ) : null}
      {(submit.error ?? cancel.error) ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {(submit.error ?? cancel.error)?.message}
        </p>
      ) : null}
    </div>
  )
}

function AddAccount(props: {
  readonly providerId: ProviderId
  readonly disabled: boolean
}): ReactNode {
  const { providerId } = props
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const add = useProviderProfileAction((bridge, id: ProviderId, name: string) =>
    bridge.addProviderProfile(id, name),
  )
  const meta = PROVIDER_META[providerId]
  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
        <span className="text-ui-xs text-muted-foreground">
          {props.disabled
            ? `Install ${meta.binary} to add accounts.`
            : providerId === 'openrouter'
              ? 'Use your own OpenRouter key. Calls are billed to its credits; removing the account removes its saved key.'
              : providerId === 'cursor'
                ? 'Cursor runs on an API key from cursor.com › Dashboard › Integrations. Agents here and your heals use it.'
                : `Another account signs in to ${meta.binary} separately and shares your skills, settings and instructions.`}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.disabled}
          data-testid="settings-provider-add-account"
          onClick={() => setOpen(true)}
        >
          <Plus />
          Add account
        </Button>
      </div>
    )
  }
  return (
    <form
      className={cn('flex flex-wrap items-center gap-2 px-5 py-3')}
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate([providerId, label], {
          onSuccess: () => {
            setLabel('')
            setOpen(false)
          },
        })
      }}
    >
      <Input
        autoFocus
        className="max-w-xs"
        value={label}
        maxLength={60}
        placeholder="Account name, e.g. Work"
        onChange={(event) => setLabel(event.target.value)}
      />
      <Button type="submit" size="sm" disabled={label.trim().length === 0 || add.isPending}>
        {providerId === 'cursor' || providerId === 'openrouter' ? 'Add' : 'Add and sign in'}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
      {add.error ? (
        <p role="alert" className="w-full text-ui-xs text-destructive">
          {add.error.message}
        </p>
      ) : null}
    </form>
  )
}
