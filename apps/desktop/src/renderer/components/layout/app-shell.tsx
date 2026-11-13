// The window once someone is signed in: header or title band, the tab strip on top or at the
// side, the page, and the status bar when a reading still lives there.
import { useCallback, type ReactNode } from 'react'
import { AppColumnFrame } from '@/components/layout/app-column-frame'
import {
  appColumnChrome,
  sideStripOwnsTitleBar,
} from '@/components/layout/header/app-title-band-kind'
import { AppHeader } from '@/components/layout/header/app-header'
import { WindowCorner } from '@/components/layout/header/window-corner-actions'
import { isFramelessDesktop } from '@/components/layout/header/title-bar-drag'
import { ConnectRepositoryDialog } from '@/components/github/connect-repository-dialog'
import { AppStatusBar } from '@/components/layout/status-bar/app-status-bar'
import { SideTabStrip } from '@/components/layout/tabs/side-strip/side-tab-strip'
import { useTabStripPlacement } from '@/components/layout/tabs/use-tab-strip-placement'
import { sideTabStripEdge } from '@/lib/layout/layout-arrangement'
import { useStatusBarVisible } from '@/lib/layout-overrides'

export function AppShell(props: { readonly children: ReactNode }): ReactNode {
  const placement = useTabStripPlacement()
  const frameless = isFramelessDesktop()
  const chrome = appColumnChrome({
    placement,
    frameless,
    platform: frameless ? desktopPlatform() : null,
  })
  const edge = sideTabStripEdge(chrome.placement)
  const statusBar = useStatusBarVisible()
  const columnRef = useCallback((_node: HTMLDivElement | null) => {}, [])
  const platform = frameless ? desktopPlatform() : null
  return (
    <>
      <AppColumnFrame
        {...chrome}
        columnRef={columnRef}
        header={<AppHeader variant="app" />}
        corner={<WindowCorner />}
        strip={
          edge === null ? null : (
            <SideTabStrip
              edge={edge}
              ownsTitleBar={sideStripOwnsTitleBar({
                placement: chrome.placement,
                frameless,
                platform,
              })}
            />
          )
        }
        banners={null}
        surface={props.children}
        mainTail={null}
        tail={statusBar ? <AppStatusBar /> : null}
      />
      <ConnectRepositoryDialog />
    </>
  )
}

function desktopPlatform(): 'darwin' | 'win32' | 'linux' {
  const ua = navigator.userAgent
  if (ua.includes('Mac')) return 'darwin'
  if (ua.includes('Windows')) return 'win32'
  return 'linux'
}
