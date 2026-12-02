import { desktopBridge } from '@/lib/api/data-client'
import { installWebBridge } from '@/lib/api/web-bridge'
import { readBrowserLocalSettings, seedLocalSettings } from '@/lib/persist/local-settings-storage'

/**
 * Boot in two steps. The persisted stores read their storage synchronously while their modules
 * load, and that storage is main's local settings file, so it is fetched and seeded first; only
 * then is the app (and every store with it) imported.
 */
async function boot(): Promise<void> {
  // Outside Electron, the same AdamantApi talks to the hosted API (and a local host when open).
  installWebBridge()
  const bridge = desktopBridge()
  let snapshot: Record<string, string> = {}
  if (bridge) {
    try {
      snapshot = await bridge.getLocalSettings()
    } catch (error) {
      // A missing or unreadable settings file must not stop the window; defaults apply.
      console.error('[adamant] could not read local settings', error)
    }
  } else {
    snapshot = readBrowserLocalSettings()
  }
  seedLocalSettings(snapshot, bridge)
  const { mountApp } = await import('./app-entry')
  mountApp()
}

void boot()
