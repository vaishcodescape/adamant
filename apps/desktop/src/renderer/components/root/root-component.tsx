import { useEffect, type ReactNode } from 'react'
import { Outlet, useRouterState } from '@tanstack/react-router'
import { AuthLandingPage } from '@/components/auth/auth-landing-page'
import { AdamantMark } from '@/components/brand/adamant-mark'
import { CommandPalette } from '@/components/command-palette/command-palette'
import { AppShell } from '@/components/layout/app-shell'
import { SystemTabModalHost } from '@/components/layout/dialogs/system-tab-modal-host'
import { OnboardingTour } from '@/components/onboarding/onboarding-tour'
import { HealNotificationWatcher } from '@/components/notifications/heal-notification-watcher'
import { AgentApprovalHost } from '@/components/workspace/agent-approval-host'
import { PreventSleepController } from '@/components/root/prevent-sleep-controller'
import { TrayBridge } from '@/components/root/tray-bridge'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { useActivitySubscription } from '@/hooks/api/use-activity'
import { useSystemWakeRefresh } from '@/hooks/api/use-app'
import { useAuthStatusSubscription, useSession, type Session } from '@/hooks/api/use-auth-status'
import { HealDirectoryBridge } from '@/hooks/heals/heal-directory-bridge'
import { prepareTabIntent } from '@/lib/tab-navigation'
import { CommandPaletteProvider } from '@/providers/command-palette-provider'
import { KeybindingProvider } from '@/providers/keybinding-provider'
import { isHomePath } from '@/stores/tabs/kinds/home'
import { settingsSectionFromPath } from '@/stores/tabs/kinds/settings'
import { tabRefForPath } from '@/stores/tabs/registry'
import { useTabsStore } from '@/stores/tabs/store'
import { useOnboardingStore } from '@/stores/onboarding/onboarding-store'

/**
 * The window's root: the boot screen while main answers who is signed in, the sign-in page
 * for nobody, and the app (shell, modals, palette) for an account.
 */
export function RootComponent(): ReactNode {
  useAuthStatusSubscription()
  useSystemWakeRefresh()
  const session = useSession()
  return (
    <>
      <TrayBridge />
      <SessionSurface session={session} />
    </>
  )
}

function SessionSurface(props: { readonly session: Session }): ReactNode {
  const { session } = props
  if (session.status === 'loading') return <BootScreen />
  if (session.status !== 'signed-in') return <AuthLandingPage />
  // Keyed so switching accounts starts from clean state.
  return <SignedInApp key={session.user.id} />
}

function SignedInApp(): ReactNode {
  useActivitySubscription()
  const completed = useOnboardingStore((state) => state.completed)
  const open = useOnboardingStore((state) => state.open)
  const setOpen = useOnboardingStore((state) => state.setOpen)
  useEffect(() => {
    if (!completed) setOpen(true)
  }, [completed, setOpen])
  return (
    <KeybindingProvider>
      <CommandPaletteProvider>
        <HealDirectoryBridge />
        <TabRouteBridge />
        <PreventSleepController />
        <HealNotificationWatcher />
        <AppShell>
          <Outlet />
        </AppShell>
        <AgentApprovalHost />
        <SystemTabModalHost />
        <CommandPalette />
        <OnboardingTour open={open} onClose={() => setOpen(false)} />
      </CommandPaletteProvider>
    </KeybindingProvider>
  )
}

/**
 * Keeps the strip's selection on the route. Every tab activation prepares the strip before it
 * navigates, so this only does work for navigations that did not start in the strip: Back and
 * Forward, a redirect, the route the window opened on.
 */
function TabRouteBridge(): ReactNode {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  useEffect(() => {
    if (isHomePath(pathname)) {
      if (useTabsStore.getState().activeItemId !== null)
        useTabsStore.setState({ activeItemId: null })
      return
    }
    const ref = tabRefForPath(pathname)
    if (ref === null) return
    switch (ref.kind) {
      case 'heal':
        prepareTabIntent({ kind: 'heal', runId: ref.id })
        return
      case 'repository':
        prepareTabIntent({ kind: 'repository', repoId: ref.id })
        return
      case 'history':
        prepareTabIntent({ kind: 'history' })
        return
      case 'settings':
        prepareTabIntent({ kind: 'settings', section: settingsSectionFromPath(pathname) })
        return
      case 'home':
        return
    }
  }, [pathname])
  return null
}

/** Shown for the moment main takes to answer; the window is already the theme's colour. */
function BootScreen(): ReactNode {
  return (
    <div
      data-boot-ground
      className="flex h-safe-dvh w-full flex-col items-center justify-center gap-4 bg-canvas text-canvas-foreground"
    >
      <AdamantMark className="size-8 text-primary" />
      <AgentSpinningDots
        className={undefined}
        testId="boot-spinner"
        variant={undefined}
        tone="muted"
      />
    </div>
  )
}
