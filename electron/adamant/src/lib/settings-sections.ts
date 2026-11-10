// Ported from traycer clients/gui-app/src/lib/settings-sections.ts (MIT). Pruned to Adamant's
// sections: Traycer's browser, layout, sounds, alerts, sessions, mobile, usage, credits, MCP,
// skills, permissions, memories, agents, routing, secrets, sandboxes, storage, members and host
// sections belong to features that are not ported.
import { type LucideIcon } from 'lucide-react'
import {
  Activity,
  Bell,
  Boxes,
  GitBranch,
  GitMerge,
  Keyboard,
  Palette,
  PlugZap,
  Settings as SettingsIcon,
  TerminalSquare,
  UserRound,
} from 'lucide-react'

export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'keybindings'
  | 'app-diagnostics'
  | 'account'
  | 'connection'
  | 'merge-mode'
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
  { id: 'app-diagnostics', label: 'Diagnostics', icon: Activity, group: 'app' },
  { id: 'account', label: 'Account', icon: UserRound, group: 'account' },
  { id: 'connection', label: 'Connection', icon: PlugZap, group: 'account' },
  { id: 'merge-mode', label: 'Merge mode', icon: GitMerge, group: 'account' },
  { id: 'providers', label: 'Providers', icon: Boxes, group: 'personal' },
  { id: 'shell', label: 'Variables & shells', icon: TerminalSquare, group: 'personal' },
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
