// Ported from traycer clients/gui-app/src/components/layout/header/use-desktop-menu-bar-active.ts (MIT).
// Traycer's in-window menu is a Windows/Linux runner-host bridge (dropped: hosts). Adamant uses
// the native title bar, so the in-window menu row stays off.

/** Always off: this build has no in-window desktop menu. */
export function useDesktopMenuBarActive(): false {
  return false
}
