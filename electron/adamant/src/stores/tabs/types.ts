// Stands in for traycer clients/gui-app/src/stores/tabs/types.ts (MIT). The shapes are Traycer's;
// the kinds are Adamant's: a heal (one run) takes the place of an epic, a repository is the
// second content kind, and Home, History and Settings keep Traycer's system tabs. Draft, Tracy
// and sample-workspace tabs are dropped features.
import { type ComponentType } from 'react'

export type HeaderTabKind = 'heal' | 'repository' | 'home' | 'history' | 'settings'

export interface TabRef {
  readonly kind: HeaderTabKind
  readonly id: string
}

export interface SystemTab {
  readonly id: string
  readonly kind: 'history' | 'settings'
  readonly name: string
  readonly lastPath: string | null
}

export type TabIcon = ComponentType<{ className: string | undefined }>

export interface HeaderTabAppearance {
  readonly color: string | null
  readonly icon: string | null
}

export type HeaderTab = { readonly appearance?: HeaderTabAppearance | null } & (
  | {
      readonly kind: 'heal'
      readonly id: string
      readonly runId: string
      readonly repositoryId: string | null
      readonly route: string
      readonly name: string
      readonly icon: TabIcon | null
      readonly canClose: boolean
      readonly canDuplicate: boolean
      readonly canOpenInNewWindow: boolean
    }
  | {
      readonly kind: 'repository'
      readonly id: string
      readonly repositoryId: string
      readonly route: string
      readonly name: string
      readonly icon: TabIcon | null
      readonly canClose: boolean
      readonly canDuplicate: boolean
      readonly canOpenInNewWindow: boolean
    }
  | {
      readonly kind: 'history'
      readonly id: 'history'
      readonly route: string
      readonly name: string
      readonly icon: TabIcon | null
      readonly canDuplicate: boolean
      readonly canOpenInNewWindow: boolean
      readonly lastPath: string | null
    }
  | {
      readonly kind: 'settings'
      readonly id: 'settings'
      readonly route: string
      readonly name: string
      readonly icon: TabIcon | null
      readonly canDuplicate: boolean
      readonly canOpenInNewWindow: boolean
      readonly lastPath: string | null
    }
  | {
      readonly kind: 'home'
      readonly id: 'home'
      readonly route: string
      readonly name: string
      readonly icon: TabIcon | null
      readonly canDuplicate: boolean
      readonly canOpenInNewWindow: boolean
    }
)

export function tabAppearance(tab: HeaderTab): HeaderTabAppearance | null {
  return tab.appearance ?? null
}

export interface TabCloseCtx {
  readonly navigateToNeighbor: () => void
}
