/**
 * What a settings element's existence can depend on. One predicate per gated
 * element decides BOTH whether the panel renders it and whether search offers
 * it, so a result can never land on a row this shell does not draw.
 */
export interface SettingsAvailabilityContext {
  /**
   * Whether main is behind this window. False in the plain-browser preview
   * (`vite dev` without Electron), where nothing that needs the desktop bridge
   * can work.
   */
  readonly desktop: boolean
}

export function alwaysAvailable(_context: SettingsAvailabilityContext): boolean {
  return true
}

export function neverOffered(_context: SettingsAvailabilityContext): boolean {
  return false
}

/** Rows that act through main: keeping the computer awake, the log file. */
export function isDesktopRowAvailable(context: SettingsAvailabilityContext): boolean {
  return context.desktop
}

/** The General panel's prevent-sleep row, shown on desktop only. */
export function isPreventSleepRowAvailable(context: SettingsAvailabilityContext): boolean {
  return context.desktop
}
