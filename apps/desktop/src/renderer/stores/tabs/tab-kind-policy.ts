import { type HeaderTabKind } from '@/stores/tabs/types'

/** Whether a kind may sit in a split pair. Adamant keeps pairs as data; no UI makes one yet. */
export const TAB_KIND_SPLIT_ELIGIBILITY = {
  heal: 'eligible',
  repository: 'eligible',
  workspace: 'eligible',
  history: 'eligible',
  settings: 'eligible',
  home: 'ineligible',
} as const satisfies Record<HeaderTabKind, 'eligible' | 'ineligible'>

export function isRegisteredTabKind(kind: string): kind is HeaderTabKind {
  return Object.hasOwn(TAB_KIND_SPLIT_ELIGIBILITY, kind)
}
