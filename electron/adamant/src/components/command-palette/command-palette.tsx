// Ported from traycer clients/gui-app/src/components/command-palette/command-palette.tsx (MIT).
// The composer-kind hook belonged to the chat composer (dropped). The context is rebuilt each
// time the palette opens, from the router adapter the provider publishes.
/**
 * Production palette mount. Builds the `CommandContext` and pulls items from
 * every registered source, then hands both to the shell.
 */
import { useState } from 'react'
import {
  CommandPaletteShell,
  RootView,
  type PaletteRootListProps,
} from '@/components/command-palette/command-palette-shell'
import { useCommandPaletteRouter } from '@/components/command-palette/command-palette-context'
import { buildCommandContext } from '@/lib/commands/context'
import { type CommandContext } from '@/lib/commands/types'
import { useCommandItems } from '@/lib/commands/use-command-items'
import { type KeybindingRouter } from '@/lib/keybindings/dispatch'
import { useCommandPaletteStore } from '@/stores/command-palette/command-palette-store'

/**
 * Computes items from every source and renders the root list. The shell mounts
 * this only inside the open dialog, so the source subscriptions run only while
 * the palette is open.
 */
function PaletteRootList(props: PaletteRootListProps) {
  const { items, loading } = useCommandItems(props.ctx)
  return <RootView {...props} items={items} loading={loading} />
}

interface BuiltCommandContext {
  readonly open: boolean
  readonly router: KeybindingRouter
  readonly ctx: CommandContext
}

/**
 * The context the sources see, built again whenever the palette opens or
 * closes. `open` is compared, not listed as a memo dependency: the compiler
 * drops a dependency the callback never reads.
 */
function useOpenedCommandContext(router: KeybindingRouter): CommandContext {
  const open = useCommandPaletteStore((state) => state.open)
  const [built, setBuilt] = useState<BuiltCommandContext>(() => ({
    open,
    router,
    ctx: buildCommandContext({ router }),
  }))
  if (built.open !== open || built.router !== router) {
    setBuilt(() => ({
      open,
      router,
      ctx: buildCommandContext({ router }),
    }))
  }
  return built.ctx
}

export function CommandPalette() {
  const router = useCommandPaletteRouter()
  const ctx = useOpenedCommandContext(router)
  return <CommandPaletteShell ctx={ctx} RootList={PaletteRootList} />
}
