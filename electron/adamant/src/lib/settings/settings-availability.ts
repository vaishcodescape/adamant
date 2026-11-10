// Ported from traycer clients/gui-app/src/lib/settings/settings-availability.ts (MIT), reduced to
// the one question Adamant's rows ask. Traycer's context carries the runner host, feature
// bridge, phone shell and soundtrack offers (dropped: hosts, mobile, soundtrack).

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

/** Kept under Traycer's name so the ported General definitions read as written. */
export function isPreventSleepRowAvailable(context: SettingsAvailabilityContext): boolean {
  return context.desktop
}
