// The Settings sections, in rail order. A section's `id` is a compatibility surface: routes
// (`/settings/<id>`), the panel table, the command palette and remembered tab paths key off it,
// so an id never changes even when its label does.
import { type LucideIcon } from 'lucide-react'
import {
  Activity,
  Bell,
  Boxes,
  FolderGit2,
  GitBranch,
  GitMerge,
  HeartPulse,
  Keyboard,
  Palette,
  PanelBottom,
  PlugZap,
  Settings as SettingsIcon,
  TerminalSquare,
  UserRound,
} from 'lucide-react'

export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'keybindings'
  | 'layout'
  | 'app-diagnostics'
  | 'account'
  | 'connection'
  | 'repositories'
  | 'merge-mode'
  | 'healing'
  | 'providers'
  | 'shell'
  | 'worktrees'
  | 'notifications'

/**
 * What a section BELONGS to. The app's own behaviour sits under Application; what the
 * signed-in account and its API decide sits under Account; what this computer runs (the
 * provider CLIs, shells and worktrees) sits under Environment. Guide has no sections yet.
 */
export type SettingsSectionGroupId = 'guide' | 'app' | 'account' | 'personal'

export interface SettingsSectionGroup {
  readonly id: SettingsSectionGroupId
  readonly label: string
}

export const SETTINGS_SECTION_GROUPS: ReadonlyArray<SettingsSectionGroup> = [
  { id: 'guide', label: 'Guide' },
  { id: 'app', label: 'Application' },
  { id: 'account', label: 'Account' },
  { id: 'personal', label: 'Environment' },
]

export interface SettingsSection {
  readonly id: SettingsSectionId
  readonly label: string
  readonly icon: LucideIcon
  readonly group: SettingsSectionGroupId
}

export const SETTINGS_SECTIONS: ReadonlyArray<SettingsSection> = [
  { id: 'general', label: 'General', icon: SettingsIcon, group: 'app' },
  { id: 'appearance', label: 'Appearance', icon: Palette, group: 'app' },
  { id: 'keybindings', label: 'Keybindings', icon: Keyboard, group: 'app' },
  // Where the app's own chrome sits. A page of its own, not a group in Appearance: its
  // controls answer "where does this live", not "what does it look like".
  { id: 'layout', label: 'Layout', icon: PanelBottom, group: 'app' },
  { id: 'app-diagnostics', label: 'Diagnostics', icon: Activity, group: 'app' },
  { id: 'account', label: 'Account', icon: UserRound, group: 'account' },
  { id: 'connection', label: 'Connection', icon: PlugZap, group: 'account' },
  // Account, not Environment: which repositories Adamant may work on is decided by the GitHub
  // App's installation, which the API knows about whichever computer asks.
  { id: 'repositories', label: 'Repositories', icon: FolderGit2, group: 'account' },
  { id: 'merge-mode', label: 'Merge mode', icon: GitMerge, group: 'account' },
  { id: 'healing', label: 'Healing', icon: HeartPulse, group: 'account' },
  { id: 'providers', label: 'Providers', icon: Boxes, group: 'personal' },
  // The id stays `shell`: the label names what the page holds now.
  { id: 'shell', label: 'Shell and environment', icon: TerminalSquare, group: 'personal' },
  { id: 'worktrees', label: 'Worktrees', icon: GitBranch, group: 'personal' },
  { id: 'notifications', label: 'Notifications', icon: Bell, group: 'personal' },
]

export function visibleSettingsSections(): ReadonlyArray<SettingsSection> {
  return SETTINGS_SECTIONS
}

export function isSettingsSectionVisible(sectionId: SettingsSectionId): boolean {
  return SETTINGS_SECTIONS.some((section) => section.id === sectionId)
}

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return SETTINGS_SECTIONS.some((section) => section.id === value)
}
