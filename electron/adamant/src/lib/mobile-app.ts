// Stub for traycer clients/gui-app/src/lib/mobile-app.ts (MIT). Traycer's Capacitor phone app
// (dropped: mobile) set these at boot; Adamant is only ever the desktop app, so every answer is
// fixed and the setters are gone.

export type MobileAppPlatform = 'ios' | 'android'

export function isMobileApp(): boolean {
  return false
}

export function isPhoneLayoutOnly(): boolean {
  return false
}

export function getMobileAppPlatform(): MobileAppPlatform | null {
  return null
}
