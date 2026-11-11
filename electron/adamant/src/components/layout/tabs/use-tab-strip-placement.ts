import { useArrangementValue } from '@/lib/layout-overrides'
import { type TabStripPlacement } from '@/lib/layout/layout-arrangement'

/**
 * The EFFECTIVE tab strip placement for this window, which on the desktop is
 * the stored arrangement pick.
 *
 * The shell and the frame read this. Settings and the palette toggle read the
 * STORED field (`useArrangementValue("tabStripPlacement")`) directly instead,
 * because they describe the layout rather than this window.
 */
export function useTabStripPlacement(): TabStripPlacement {
  return useArrangementValue('tabStripPlacement')
}
