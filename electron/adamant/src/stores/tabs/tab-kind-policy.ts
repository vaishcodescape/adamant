// Ported from traycer clients/gui-app/src/stores/tabs/tab-kind-policy.ts (MIT), for Adamant's kinds.
import { type HeaderTabKind } from '@/stores/tabs/types'

/** Whether a kind may sit in a split pair. Adamant keeps pairs as data; no UI makes one yet. */
export const TAB_KIND_SPLIT_ELIGIBILITY = {
  heal: 'eligible',
  repository: 'eligible',
  history: 'eligible',
  settings: 'eligible',
  home: 'ineligible',
} as const satisfies Record<HeaderTabKind, 'eligible' | 'ineligible'>

export function isRegisteredTabKind(kind: string): kind is HeaderTabKind {
  return Object.hasOwn(TAB_KIND_SPLIT_ELIGIBILITY, kind)
}
