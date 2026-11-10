// Session commands that are not keybindings. A live account can switch into sample data; the
// sample session can go back to the sign-in page. Sign out itself is `app.sign-out`.
import { useMemo } from 'react'
import { exploreSampleData } from '@/lib/commands/actions/sign-out'
import { type CommandItem, type ReactCommandSource } from '@/lib/commands/types'
import { useSession } from '@/hooks/api/use-auth-status'
import { useSessionModeStore } from '@/stores/auth/session-mode-store'

export const sessionSource: ReactCommandSource = {
  id: 'session',
  useItems: () => {
    const session = useSession()
    const source = session.status === 'signed-in' ? session.source : null
    return useMemo<ReadonlyArray<CommandItem>>(() => {
      if (source === 'live') return [EXPLORE_ITEM]
      if (source === 'demo') return [SIGN_IN_ITEM]
      return []
    }, [source])
  },
}

const EXPLORE_ITEM: CommandItem = {
  id: 'session:explore-sample',
  label: 'Explore sample data',
  description: 'Leave this account and look around with the bundled sample heals.',
  keywords: ['demo', 'sample', 'preview'],
  group: 'actions',
  scope: 'actions',
  shortcut: null,
  actionId: null,
  run: () => exploreSampleData(),
  subpage: null,
}

const SIGN_IN_ITEM: CommandItem = {
  id: 'session:sign-in',
  label: 'Sign in',
  description: 'Leave the sample data and sign in with GitHub.',
  keywords: ['login', 'github', 'account'],
  group: 'actions',
  scope: 'actions',
  shortcut: null,
  actionId: null,
  run: () => {
    useSessionModeStore.getState().setDemo(false)
  },
  subpage: null,
}
