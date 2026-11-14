import { PROVIDER_DEFINITIONS } from '@adamant/contract/providers'
import { type ProviderId } from '@adamant/desktop-contract'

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

export const PROVIDER_META: Readonly<Record<ProviderId, ProviderMeta>> = PROVIDER_DEFINITIONS
