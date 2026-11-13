import { useEffect, type ReactNode } from 'react'
import { desktopBridge } from '@/lib/api/data-client'
import { installTitleBarOverlayThemeSync } from '@/lib/title-bar-overlay-theme'

/**
 * Tells main the theme's title band colours on every theme change, so the Windows and Linux
 * window controls match, the reload background is right, and the next launch opens in the
 * saved colour (`window:set-chrome-colors`).
 */
export function ChromeColorsBridge(): ReactNode {
  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) return
    return installTitleBarOverlayThemeSync(
      {
        setTitleBarOverlay: (color, symbolColor, themeSource) =>
          bridge.setChromeColors({ color, symbolColor, themeSource }),
      },
      document,
    )
  }, [])
  return null
}
