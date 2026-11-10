// Stands in for traycer clients/gui-app/src/components/layout/tabs/mobile-strip-form-context.ts
// (MIT). The phone strip form is a dropped feature (mobile). Collapse is the desktop rail.
import { useSideStripCollapsed } from '@/stores/layout/side-tab-strip-store'

/** There is no phone shell, so the strip never takes the mobile form. */
export function useMobileStripForm(): null {
  return null
}

/** The rail the handle drag is drawing, else the stored collapsed flag. */
export function useSideStripDrawnCollapsed(): boolean {
  return useSideStripCollapsed()
}

/** The side strip is only mounted when the tabs are at the side, so collapse is offered. */
export function useSideStripCollapseOffered(): boolean {
  return true
}
