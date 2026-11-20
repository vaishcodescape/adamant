import {
  FileDiff,
  FlaskConical,
  GitPullRequest,
  ListTree,
  Rocket,
  ScrollText,
  Share2,
  type LucideIcon,
} from 'lucide-react'
import { shellPanelDomId } from '@/components/workspace-shell/shell-types'
import { type HealPaneId, type HealPanelId } from '@/stores/heals/heal-view-store'

interface HealViewMeta {
  readonly title: string
  readonly icon: LucideIcon
}

/** The rail's icons and the sidebar's headers. */
export const HEAL_PANEL_META: Readonly<Record<HealPanelId, HealViewMeta>> = {
  timeline: { title: 'Timeline', icon: ListTree },
  changes: { title: 'Changes', icon: FileDiff },
  sandbox: { title: 'Sandbox', icon: FlaskConical },
  'pull-request': { title: 'Pull request', icon: GitPullRequest },
  deploy: { title: 'Deploy', icon: Rocket },
  sharing: { title: 'Sharing', icon: Share2 },
}

/** The canvas tabs. A panel and the pane it opens share an icon, so one reads as the other. */
export const HEAL_PANE_META: Readonly<Record<HealPaneId, HealViewMeta>> = {
  transcript: { title: 'Transcript', icon: ScrollText },
  changes: { title: 'Changes', icon: FileDiff },
  sandbox: { title: 'Sandbox', icon: FlaskConical },
  'pull-request': { title: 'Pull request', icon: GitPullRequest },
}

/**
 * The sidebar panel's element id, which its rail tab names in `aria-controls`. `scopeId` is the
 * surface's own `useId`, so two heals side by side never share an id.
 */
export function healPanelDomId(scopeId: string, panel: HealPanelId): string {
  return shellPanelDomId(scopeId, panel)
}
