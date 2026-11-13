import { type ReactNode } from 'react'
import { type ApiUser } from '@adamant/desktop-contract'
import { PersonAvatar } from '@/components/auth/person-avatar'
import { healTone } from '@/components/heals/heal-status'
import { Badge } from '@/components/ui/badge'
import { useApiHealthQuery } from '@/hooks/api/use-app'
import { showsAccountEmail } from '@/lib/auth/account-identity'
import { cn } from '@/lib/utils'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { useNeedsYouItems } from '@/stores/notifications/needs-you-items'

const PROVIDER_LABEL: Readonly<Record<string, string>> = {
  github: 'GitHub',
  google: 'Google',
}

export type ApiReach = 'ok' | 'down' | 'unknown'

export const API_REACH_FILL: Readonly<Record<ApiReach, string>> = {
  ok: 'bg-success',
  down: 'bg-destructive',
  unknown: 'bg-muted-foreground/50',
}

export const API_REACH_LABEL: Readonly<Record<ApiReach, string>> = {
  ok: 'Connected to Adamant',
  down: 'Adamant is offline',
  unknown: 'Checking the connection to Adamant',
}

/**
 * The connection in one word, wherever the app shows it. The server's address appears only in
 * Settings ▸ Connection; everywhere else says whether it answers, not where it is.
 */
export const CONNECTION_WORD: Readonly<Record<ApiReach, string>> = {
  ok: 'Connected',
  down: 'Offline',
  // Only until the first health check answers, a moment after launch.
  unknown: 'Checking…',
}

/** Whether the server is answering, for the dot beside the account and the word after it. */
export function useApiReach(): { readonly reach: ApiReach; readonly label: string } {
  const health = useApiHealthQuery()
  const reach: ApiReach = health.data === undefined ? 'unknown' : health.data.ok ? 'ok' : 'down'
  return { reach, label: CONNECTION_WORD[reach] }
}

/**
 * What this account has in flight. "Need you" is the strip's own list, so the card and the
 * strip's section never disagree; the other two are counted from the heals the strip holds.
 */
function useHealCounts(): ReadonlyArray<readonly [label: string, count: number, tone: string]> {
  const heals = useHealDirectoryStore((state) => state.heals)
  const needsYou = useNeedsYouItems().length
  let working = 0
  let merged = 0
  for (const heal of Object.values(heals)) {
    const tone = healTone(heal.status)
    if (tone === 'working') working += 1
    else if (tone === 'success') merged += 1
  }
  return [
    ['Need you', needsYou, needsYou > 0 ? 'text-warning-foreground' : 'text-foreground'],
    ['Working', working, 'text-foreground'],
    ['Merged', merged, 'text-foreground'],
  ]
}

/**
 * Who is signed in, at the head of the account menu: the picture, the name and how the account
 * signs in, whether this window is connected, and what the account has in flight.
 */
export function UserProfileCard(props: {
  readonly user: ApiUser
  readonly avatarUrl: string | null
}): ReactNode {
  const { user } = props
  const showEmail = showsAccountEmail(user)
  const api = useApiReach()
  const counts = useHealCounts()
  return (
    <div
      data-testid="user-profile-card"
      className="flex flex-col gap-3 rounded-lg bg-foreground/3 p-3 ring-1 ring-border/60 ring-inset"
    >
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar userId={user.id} name={user.name} avatarUrl={props.avatarUrl} size="lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-ui-sm font-medium text-foreground select-text">
            {user.name}
          </span>
          {showEmail ? (
            <span className="truncate text-ui-xs text-muted-foreground select-text">
              {user.email ?? 'No email on this account'}
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
        {user.providers.map((provider) => (
          <Badge key={provider} variant="muted">
            {PROVIDER_LABEL[provider] ?? provider}
          </Badge>
        ))}
        <span className="ml-auto flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
          <span
            role="img"
            aria-label={API_REACH_LABEL[api.reach]}
            className={cn('size-1.5 shrink-0 rounded-full', API_REACH_FILL[api.reach])}
          />
          <span className="truncate" data-testid="user-profile-connection">
            {api.label}
          </span>
        </span>
      </div>
      <dl className="grid grid-cols-3 divide-x divide-border/50 border-t border-border/50 pt-2.5">
        {counts.map(([label, count, tone]) => (
          <div key={label} className="min-w-0 px-3 first:pl-0 last:pr-0">
            <dt className="truncate text-ui-xs text-muted-foreground">{label}</dt>
            <dd className={cn('text-title-sm tabular-nums', tone)}>{count}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
