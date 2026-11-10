// Ported from traycer clients/gui-app/src/providers/command-palette-provider.tsx (MIT). The test
// shell belonged to Traycer's palette tests. Adamant mounts one palette from the root, inside
// the router, so this provider only publishes the router adapter and the open-palette chord.
/**
 * Mounts the palette's keybinding bridge and publishes the shared router
 * adapter via `CommandPaletteRouterContext`. The palette itself is rendered
 * by the root, once, as a child of this provider.
 */
import { useMemo, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { CommandPaletteRouterContext } from '@/components/command-palette/command-palette-context'
import { usePaletteKeybindingBridge } from '@/hooks/command-palette/use-command-palette'
import { routerAdapterFor } from '@/lib/keybindings/router-adapter'

interface CommandPaletteProviderProps {
  readonly children: ReactNode
}

export function CommandPaletteProvider(props: CommandPaletteProviderProps) {
  const router = useRouter()
  const adapter = useMemo(() => routerAdapterFor(router), [router])
  return (
    <CommandPaletteRouterContext.Provider value={adapter}>
      <PaletteKeybindingBridge />
      {props.children}
    </CommandPaletteRouterContext.Provider>
  )
}

function PaletteKeybindingBridge() {
  usePaletteKeybindingBridge()
  return null
}
