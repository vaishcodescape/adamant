import {
  Bot,
  Bug,
  Eye,
  FilePen,
  GitMerge,
  GitPullRequest,
  ListChecks,
  ShieldOff,
  Split,
  type LucideIcon,
} from 'lucide-react'
import { type AgentMode } from '@adamant/desktop-contract'
import { type SettingsSectionId } from '@/lib/settings-sections'
import { type AccessMode } from '@/stores/composer/composer-store'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'

export interface AccessOption {
  readonly id: AccessMode
  readonly label: string
  readonly description: string
  readonly icon: LucideIcon
}

// One sentence per mode, and the icons read as a dial: an eye (you watch everything), a pen
// (edits flow), a shield off (nothing reviews).
const SUPERVISED_ACCESS: AccessOption = {
  id: 'supervised',
  label: 'Supervised',
  description: 'Asks before every command and file change.',
  icon: Eye,
}

export const ACCESS_OPTIONS: ReadonlyArray<AccessOption> = [
  SUPERVISED_ACCESS,
  {
    id: 'auto_accept_edits',
    label: 'Auto-accept edits',
    description: 'Edits go through. Commands still ask.',
    icon: FilePen,
  },
  {
    id: 'full_access',
    label: 'Full access',
    description: 'Runs everything. Nothing asks.',
    icon: ShieldOff,
  },
]

export function findAccessOption(id: AccessMode): AccessOption {
  return ACCESS_OPTIONS.find((option) => option.id === id) ?? SUPERVISED_ACCESS
}

export interface AgentModeOption {
  readonly id: AgentMode
  readonly label: string
  readonly description: string
  readonly icon: LucideIcon
  /** The prompt's placeholder in this mode, so the box says what to write. */
  readonly placeholder: string
}

const AGENT_MODE: AgentModeOption = {
  id: 'agent',
  label: 'Agent',
  description: 'Makes the change directly.',
  icon: Bot,
  placeholder: 'Describe a task for your coding agent',
}

export const AGENT_MODE_OPTIONS: ReadonlyArray<AgentModeOption> = [
  AGENT_MODE,
  {
    id: 'plan',
    label: 'Plan',
    description: 'Read-only. Investigates and returns a plan for you to approve first.',
    icon: ListChecks,
    placeholder: 'Describe what to plan',
  },
  {
    id: 'debug',
    label: 'Debug',
    description: 'Reproduces the bug, logs to find the cause, fixes it and cleans up.',
    icon: Bug,
    placeholder: 'Describe the bug and how to reproduce it',
  },
  {
    id: 'multi-task',
    label: 'Multi-task',
    description: 'Proposes a split into parallel tasks, one worktree each, for you to confirm.',
    icon: Split,
    placeholder: 'Describe the work to split into parallel tasks',
  },
]

export function findAgentModeOption(id: AgentMode): AgentModeOption {
  return AGENT_MODE_OPTIONS.find((option) => option.id === id) ?? AGENT_MODE
}

/** The account's `autoMerge` setting, as the two choices the pill names. */
export type MergeModeId = 'auto' | 'manual'

export interface MergeModeOption {
  readonly id: MergeModeId
  readonly label: string
  readonly description: string
  readonly icon: LucideIcon
}

const MANUAL_MERGE: MergeModeOption = {
  id: 'manual',
  label: 'Manual review',
  description: 'Adamant opens the pull request and waits for you.',
  icon: GitPullRequest,
}

export const MERGE_MODE_OPTIONS: ReadonlyArray<MergeModeOption> = [
  {
    id: 'auto',
    label: 'Auto-merge',
    description: 'Adamant merges its own pull request once the sandbox passes.',
    icon: GitMerge,
  },
  MANUAL_MERGE,
]

export function findMergeModeOption(id: MergeModeId): MergeModeOption {
  return MERGE_MODE_OPTIONS.find((option) => option.id === id) ?? MANUAL_MERGE
}

/** Opens one Settings section over Home. A no-op before the modal host has mounted. */
export function openSettingsSection(section: SettingsSectionId): void {
  getSystemTabModalApi()?.openSettings({ section, resetToGeneral: false, tab: null })
}
