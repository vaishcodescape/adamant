import { useConnectReposStore } from '@/stores/github/connect-repos-store'
import { useEffect, useMemo, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { type TrayCommand } from '@adamant/desktop-contract'
import { useApiHealthQuery } from '@/hooks/api/use-app'
import { useAuthStartGithubMutation, useSession } from '@/hooks/api/use-auth-status'
import { desktopBridge } from '@/lib/api/data-client'
import { signOutOfSession } from '@/lib/commands/actions/sign-out'
import { healTabIntent, homeTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { trayStateFor } from '@/lib/tray/tray-state'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { useNeedsYouItems } from '@/stores/notifications/needs-you-items'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'

/**
 * Keeps the menu-bar menu in step with this window, and carries out what is chosen there. The
 * menu is main's; everything it shows (the heals, who is signed in, the API reading) is known
 * here, so it is pushed whenever it changes. Mounted for every session state, because the menu
 * offers Sign In to a signed-out window too.
 */
export function TrayBridge(): ReactNode {
  const session = useSession()
  const order = useHealDirectoryStore((state) => state.order)
  const heals = useHealDirectoryStore((state) => state.heals)
  const needsYou = useNeedsYouItems()
  const health = useApiHealthQuery()
  const navigate = useNavigate()
  const startSignIn = useAuthStartGithubMutation().mutate

  const state = useMemo(
    () =>
      trayStateFor({
        session,
        order,
        heals,
        needsYou: needsYou.map((item) => item.runId),
        health: health.data,
      }),
    [session, order, heals, needsYou, health.data],
  )
  // Compared as text, so a refetch that changes nothing the menu shows does not rebuild it.
  const serialized = JSON.stringify(state)
  useEffect(() => {
    const bridge = desktopBridge()
    if (bridge === null) return
    bridge.setTrayState(state).catch((error: unknown) => {
      console.error('[adamant] could not update the menu-bar menu', error)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `serialized` stands for `state`
  }, [serialized])

  const signedIn = session.status === 'signed-in'
  useEffect(() => {
    const bridge = desktopBridge()
    if (bridge === null) return
    return bridge.onTrayCommand((command: TrayCommand) => {
      switch (command.kind) {
        case 'open-heal':
          if (signedIn) navigateToTabIntent(navigate, healTabIntent(command.runId), undefined)
          return
        case 'new-heal':
          if (signedIn) {
            navigateToTabIntent(navigate, homeTabIntent(), undefined)
            useConnectReposStore.getState().setOpen(true)
          }
          return
        case 'open-history':
          getSystemTabModalApi()?.openHistory()
          return
        case 'open-settings':
          getSystemTabModalApi()?.openSettings({ section: null, resetToGeneral: true, tab: null })
          return
        case 'sign-in':
          if (!signedIn) startSignIn()
          return
        case 'sign-out':
          void signOutOfSession()
          return
      }
    })
  }, [navigate, signedIn, startSignIn])

  return null
}
