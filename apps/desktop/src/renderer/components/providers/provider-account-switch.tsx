import { type ReactNode } from 'react'
import { type ProviderId, type ProviderProfile } from '@adamant/desktop-contract'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  providerAccounts,
  selectedAccount,
  useProviderProfileAction,
  useProviderProfilesQuery,
} from '@/hooks/api/use-provider-profiles'

const TERMINAL = 'terminal'

/** An account's colour, the mark that tells accounts apart in tight places. */
export function AccountDot(props: { readonly color: string }): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ backgroundColor: props.color }}
    />
  )
}

/** Signed in and switched on: the accounts a provider may run as. */
export function usableAccounts(accounts: ReadonlyArray<ProviderProfile>): ProviderProfile[] {
  return accounts.filter(
    (account) => account.kind === 'ambient' || (account.enabled && account.signedIn !== false),
  )
}

/**
 * Which account a provider runs as. With one usable account there is nothing to choose, and the
 * row only says who it is.
 */
export function ProviderAccountSwitch(props: {
  readonly providerId: ProviderId
  readonly disabled: boolean
}): ReactNode {
  const profiles = useProviderProfilesQuery()
  const select = useProviderProfileAction(
    (bridge, providerId: ProviderId, profileId: string | null) =>
      bridge.selectProviderProfile(providerId, profileId),
  )
  const accounts = usableAccounts(providerAccounts(profiles.data, props.providerId))
  const current = selectedAccount(profiles.data, props.providerId)
  if (current === null) return null
  const who = current.identity?.email ?? null
  if (accounts.length <= 1) {
    return who === null ? null : (
      <span className="min-w-0 truncate text-ui-xs text-muted-foreground" title={who}>
        {who}
      </span>
    )
  }
  return (
    <Select
      value={current.id ?? TERMINAL}
      disabled={props.disabled || select.isPending}
      onValueChange={(next) => select.mutate([props.providerId, next === TERMINAL ? null : next])}
    >
      <SelectTrigger
        size="xs"
        aria-label="Account"
        className="h-6 max-w-[11rem] min-w-0 border-transparent px-1.5"
        data-testid={`provider-account-${props.providerId}`}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {accounts.map((account) => (
          <SelectItem key={account.id ?? TERMINAL} value={account.id ?? TERMINAL}>
            <AccountDot color={account.accentColor} />
            <span className="truncate">{account.label}</span>
            {account.identity?.email ? (
              <span className="truncate text-muted-foreground">{account.identity.email}</span>
            ) : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
