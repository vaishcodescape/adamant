import { Eye, FilePen, GitMerge, GitPullRequest, ShieldOff, type LucideIcon } from 'lucide-react'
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
