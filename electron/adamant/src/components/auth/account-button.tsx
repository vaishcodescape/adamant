import { type ComponentPropsWithRef, type ReactNode } from 'react'
import { ChevronsUpDown } from 'lucide-react'
import { type ApiUser } from '@adamant/shared'
import { UserMenu, UserMenuAvatar } from '@/components/auth/user-menu'
import {
  API_REACH_FILL,
  API_REACH_LABEL,
  apiHost,
  useApiReach,
} from '@/components/auth/user-profile-card'
import {
  SIDE_STRIP_ACCOUNT_ROW_CLASS,
  SIDE_STRIP_HOST_DOT_CLASS,
  SIDE_STRIP_NAV_TILE_CLASS,
  SIDE_TAB_HOVER_CLASS,
} from '@/components/layout/tabs/side-strip/side-strip-tokens'
import { useSession } from '@/hooks/api/use-auth-status'
import { type DataSource } from '@/lib/api/data-client'
import { cn } from '@/lib/utils'

/**
 * The account button, wherever it is drawn: the strip foot's two-line row (`row`), the collapsed
 * rail's avatar tile (`tile`), or the header's avatar (`avatar`). Each opens the same menu.
 * Draws nothing while nobody is signed in.
 */
export function AccountButton(props: { readonly form: 'row' | 'tile' | 'avatar' }): ReactNode {
  const session = useSession()
  if (session.status !== 'signed-in') return null
  return (
    <UserMenu
      user={session.user}
      source={session.source}
      apiUrl={session.apiUrl}
      trigger={
        props.form === 'avatar' ? null : (
          <AccountRowButton
            collapsed={props.form === 'tile'}
            user={session.user}
            source={session.source}
            apiUrl={session.apiUrl}
          />
        )
      }
    />
  )
}

/**
 * The account row: the avatar with the API's dot, the name, and the API this window talks to.
 * Collapsed, the avatar tile alone. It is the menu's trigger, so it takes the trigger's props.
 */
function AccountRowButton(
  props: ComponentPropsWithRef<'button'> & {
    readonly collapsed: boolean
    readonly user: ApiUser
    readonly source: DataSource
    readonly apiUrl: string
  },
): ReactNode {
  const { collapsed, user, source, apiUrl, className, ...buttonProps } = props
  const api = useApiReach()
  return (
    <button
      type="button"
      data-layout-passive
      data-testid="user-menu-trigger"
      aria-label={collapsed ? 'Open account menu' : undefined}
      {...buttonProps}
      className={cn(
        'flex min-w-0 shrink-0 items-center text-left outline-none select-none [-webkit-app-region:no-drag] focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-foreground/8',
        SIDE_TAB_HOVER_CLASS,
        collapsed
          ? cn(SIDE_STRIP_NAV_TILE_CLASS, 'justify-center')
          : cn(SIDE_STRIP_ACCOUNT_ROW_CLASS, 'w-full'),
        className,
      )}
    >
      <span className="relative flex shrink-0">
        <UserMenuAvatar user={user} size="sm" />
        {/* The sample session never calls the API, so there is no reach to show for it. */}
        {source === 'demo' ? null : (
          <span
            role="img"
            aria-label={API_REACH_LABEL[api.reach]}
            data-testid="side-strip-api-reach"
            data-reach={api.reach}
            className={cn(SIDE_STRIP_HOST_DOT_CLASS, API_REACH_FILL[api.reach])}
          />
        )}
      </span>
      {collapsed ? null : (
        <>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-ui-sm font-medium text-foreground">{user.username}</span>
            <span className="truncate text-ui-xs text-muted-foreground">
              {source === 'demo' ? 'Sample data' : apiHost(apiUrl)}
            </span>
          </span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </>
      )}
    </button>
  )
}
