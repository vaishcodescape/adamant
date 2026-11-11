import { useState, type ReactElement, type ReactNode } from 'react'
import {
  FlaskConical,
  Keyboard,
  LogOut,
  Monitor,
  Moon,
  Settings,
  Sun,
  SunMoon,
  UserRound,
} from 'lucide-react'
import { type ApiUser } from '@adamant/shared'
import { PersonAvatar } from '@/components/auth/person-avatar'
import { UserProfileCard } from '@/components/auth/user-profile-card'
import { useColumnOverlayPlacement } from '@/components/layout/column-edge-context'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useAvatarQuery } from '@/hooks/api/use-avatar'
import { type DataSource } from '@/lib/api/data-client'
import { signOutOfSession } from '@/lib/commands/actions/sign-out'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { type SettingsSectionId } from '@/lib/settings-sections'
import { useTitleBarDragSuppression } from '@/stores/layout/title-bar-drag-store'
import { useBindingForAction } from '@/stores/settings/keybinding-store'
import { useSettingsStore, type ThemeMode } from '@/stores/settings/settings-store'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'

export interface UserMenuProps {
  readonly user: ApiUser
  readonly source: DataSource
  readonly apiUrl: string
  /**
   * The element that opens the menu, or `null` for the avatar button. A custom trigger (the strip
   * foot's account row) must be one focusable element that takes a ref.
   */
  readonly trigger: ReactElement | null
}

const THEME_MODES: ReadonlyArray<{
  readonly id: ThemeMode
  readonly label: string
  readonly icon: typeof Sun
}> = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
]

function isThemeMode(value: string): value is ThemeMode {
  return THEME_MODES.some((mode) => mode.id === value)
}

function openSettings(section: SettingsSectionId | null): void {
  getSystemTabModalApi()?.openSettings({ section, resetToGeneral: section === null, tab: null })
}

/** The signed-in person's avatar: their picture, or their initials. */
export function UserMenuAvatar(props: {
  readonly user: ApiUser
  readonly size: 'sm' | 'default'
}): ReactNode {
  const avatar = useAvatarQuery()
  return (
    <PersonAvatar
      userId={props.user.id}
      name={props.user.username}
      avatarUrl={avatar.data ?? null}
      size={props.size}
    />
  )
}

/**
 * The account menu: the profile card, then the places an account goes (its settings, the app's
 * settings, the theme, the shortcuts) and the way out. Outside-click and Escape dismissal come
 * from Radix.
 */
export function UserMenu(props: UserMenuProps): ReactNode {
  const { user, source } = props
  const placement = useColumnOverlayPlacement('foot')
  const [open, setOpen] = useState(false)
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const settingsChord = useBindingForAction('app.settings.open')
  const avatar = useAvatarQuery()
  const theme = useSettingsStore((state) => state.theme)
  const setTheme = useSettingsStore((state) => state.setTheme)
  const demo = source === 'demo'
  // A menu anchored to the title band needs the band to let a click through to dismiss it.
  useTitleBarDragSuppression('user-menu', open)

  const signOut = (): void => {
    setSigningOut(true)
    void signOutOfSession().finally(() => {
      setSigningOut(false)
      setConfirmingSignOut(false)
    })
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <TooltipWrapper
          label={open ? null : user.username}
          side={placement?.side ?? 'bottom'}
          sideOffset={6}
          align={placement?.align}
        >
          <DropdownMenuTrigger asChild>
            {props.trigger ?? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Open account menu"
                data-layout-passive
                data-testid="user-menu-trigger"
                className="rounded-full"
              >
                <UserMenuAvatar user={user} size="sm" />
              </Button>
            )}
          </DropdownMenuTrigger>
        </TooltipWrapper>
        <DropdownMenuContent
          side={placement?.side ?? 'bottom'}
          align={placement?.align ?? 'end'}
          sideOffset={6}
          className="flex w-72 max-w-[calc(100vw-1.5rem)] flex-col overflow-y-hidden"
          data-testid="user-menu-content"
        >
          <div className="shrink-0 p-0.5 pb-1" data-testid="user-menu-identity">
            <UserProfileCard
              user={user}
              source={source}
              apiUrl={props.apiUrl}
              avatarUrl={avatar.data ?? null}
            />
          </div>
          <div className="shrink-0" data-testid="user-menu-account-actions">
            <DropdownMenuItem
              data-testid="user-menu-account"
              onSelect={() => {
                setOpen(false)
                openSettings('account')
              }}
            >
              <UserRound className="size-3.5" />
              Account
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="user-menu-app-settings"
              onSelect={() => {
                setOpen(false)
                openSettings(null)
              }}
            >
              <Settings className="size-3.5" />
              App settings
              {settingsChord === null ? null : (
                <DropdownMenuShortcut>{formatChordForDisplay(settingsChord)}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-testid="user-menu-theme">
                <SunMoon className="size-3.5" />
                Theme
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-40">
                <DropdownMenuRadioGroup
                  value={theme}
                  onValueChange={(value) => {
                    if (isThemeMode(value)) setTheme(value)
                  }}
                >
                  {THEME_MODES.map((mode) => (
                    <DropdownMenuRadioItem key={mode.id} value={mode.id}>
                      <mode.icon className="size-3.5" />
                      {mode.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem
              data-testid="user-menu-keybindings"
              onSelect={() => {
                setOpen(false)
                openSettings('keybindings')
              }}
            >
              <Keyboard className="size-3.5" />
              Keyboard shortcuts
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {demo ? (
              <DropdownMenuItem
                data-testid="user-menu-leave-sample"
                onSelect={() => {
                  setOpen(false)
                  void signOutOfSession()
                }}
              >
                <FlaskConical className="size-3.5" />
                Leave sample data
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                data-testid="user-menu-sign-out"
                variant="destructive"
                onSelect={() => {
                  setOpen(false)
                  setConfirmingSignOut(true)
                }}
              >
                <LogOut className="size-3.5" />
                Sign out
              </DropdownMenuItem>
            )}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDestructiveDialog
        open={confirmingSignOut}
        onOpenChange={setConfirmingSignOut}
        title={`Sign out ${user.username}?`}
        description="This window stops showing your heals until you sign in again with GitHub. Heals already running keep going on the server."
        cascadeSummary={null}
        actionLabel="Sign out"
        isPending={signingOut}
        blockedReason={null}
        onConfirm={signOut}
      />
    </>
  )
}
