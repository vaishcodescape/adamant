import { type ProviderId } from '@adamant/shared'

/** How each coding-agent CLI is named in the UI. */
export interface ProviderMeta {
  readonly id: ProviderId
  /** The product, as its maker writes it: "Claude Code". */
  readonly label: string
  /** One word for tight places such as a status-bar segment: "Claude". */
  readonly shortLabel: string
  /** The command a user types, shown where the CLI is missing. */
  readonly binary: string
}

export const PROVIDER_META: Readonly<Record<ProviderId, ProviderMeta>> = {
  claude: { id: 'claude', label: 'Claude Code', shortLabel: 'Claude', binary: 'claude' },
  codex: { id: 'codex', label: 'Codex', shortLabel: 'Codex', binary: 'codex' },
  cursor: { id: 'cursor', label: 'Cursor', shortLabel: 'Cursor', binary: 'cursor-agent' },
}
