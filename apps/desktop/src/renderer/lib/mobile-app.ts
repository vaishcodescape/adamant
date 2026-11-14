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
