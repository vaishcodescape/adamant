import { type ReactNode } from 'react'
import { type ApiUser } from '@adamant/shared'
import { PersonAvatar } from '@/components/auth/person-avatar'
import { healTone } from '@/components/heals/heal-status'
import { Badge } from '@/components/ui/badge'
import { useApiHealthQuery } from '@/hooks/api/use-app'
import { type DataSource } from '@/lib/api/data-client'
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
  ok: 'The Adamant API is answering',
  down: 'The Adamant API is not answering',
  unknown: 'Checking the Adamant API',
}

/** Whether the API this window talks to is answering, for the dot beside the account. */
export function useApiReach(): { readonly reach: ApiReach; readonly detail: string } {
  const health = useApiHealthQuery()
  if (health.data === undefined) return { reach: 'unknown', detail: 'checking' }
  if (!health.data.ok) return { reach: 'down', detail: 'unreachable' }
  return { reach: 'ok', detail: `${health.data.latencyMs ?? 0}ms` }
}

export function apiHost(apiUrl: string): string {
  try {
    return new URL(apiUrl).host
  } catch {
    return apiUrl
  }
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
 * signs in, the API this window talks to, and what the account has in flight.
 */
export function UserProfileCard(props: {
  readonly user: ApiUser
  readonly source: DataSource
  readonly apiUrl: string
  readonly avatarUrl: string | null
}): ReactNode {
  const { user, source } = props
  const demo = source === 'demo'
  const showEmail = demo || showsAccountEmail(user)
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
              {demo ? 'Exploring with sample heals' : (user.email ?? 'No email on this account')}
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
        {demo ? (
          <Badge variant="muted">Sample data</Badge>
        ) : (
          user.providers.map((provider) => (
            <Badge key={provider} variant="muted">
              {PROVIDER_LABEL[provider] ?? provider}
            </Badge>
          ))
        )}
        {/* The sample session never calls the API, so its reach says nothing about this window. */}
        {demo ? null : (
          <span className="ml-auto flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
            <span
              role="img"
              aria-label={API_REACH_LABEL[api.reach]}
              className={cn('size-1.5 shrink-0 rounded-full', API_REACH_FILL[api.reach])}
            />
            <span className="truncate">{apiHost(props.apiUrl)}</span>
            <span aria-hidden className="text-muted-foreground/60">
              ·
            </span>
            <span className="shrink-0 tabular-nums">{api.detail}</span>
          </span>
        )}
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
