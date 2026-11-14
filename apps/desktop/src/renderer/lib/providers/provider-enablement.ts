import { PROVIDER_IDS, type ProviderId } from '@adamant/desktop-contract'

/**
 * Which coding-agent CLIs the user has turned off. A provider that is off leaves the model
 * picker and the status bar's usage readings; nothing about the CLI itself changes. The rules
 * live here, apart from the store, so every surface that lists providers applies the same ones.
 */

/** Shown where the last enabled provider's switch refuses to turn off. */
export const PROVIDER_ENABLEMENT_FLOOR_HINT = 'At least one provider must stay enabled.'

/**
 * A saved list of disabled providers, read back: known ids only, in provider order. A list that
 * names every provider is not one the switches can produce (the last one refuses), so it reads
 * as nothing disabled instead of leaving the picker with no provider to offer.
 */
export function readDisabledProviderIds(saved: unknown): ProviderId[] {
  if (!Array.isArray(saved)) return []
  const disabled = PROVIDER_IDS.filter((id) => saved.includes(id))
  return disabled.length >= PROVIDER_IDS.length ? [] : disabled
}

export function isProviderEnabled(
  id: ProviderId,
  disabledProviderIds: ReadonlyArray<ProviderId>,
): boolean {
  return !disabledProviderIds.includes(id)
}

/** The providers that are on, in provider order. Never empty. */
export function enabledProviderIds(disabledProviderIds: ReadonlyArray<ProviderId>): ProviderId[] {
  const enabled = PROVIDER_IDS.filter((id) => isProviderEnabled(id, disabledProviderIds))
  return enabled.length === 0 ? [...PROVIDER_IDS] : enabled
}

/** Why this provider cannot be turned off, or null when it can. */
export function providerDisableBlockedReason(
  id: ProviderId,
  disabledProviderIds: ReadonlyArray<ProviderId>,
): string | null {
  if (!isProviderEnabled(id, disabledProviderIds)) return null
  return enabledProviderIds(disabledProviderIds).length <= 1 ? PROVIDER_ENABLEMENT_FLOOR_HINT : null
}

/**
 * The disabled list after one switch is flipped. Turning off the last enabled provider is
 * refused, and the list comes back unchanged.
 */
export function withProviderEnabled(
  disabledProviderIds: ReadonlyArray<ProviderId>,
  id: ProviderId,
  enabled: boolean,
): ProviderId[] {
  if (!enabled && providerDisableBlockedReason(id, disabledProviderIds) !== null) {
    return [...disabledProviderIds]
  }
  // Rebuilt in provider order, so the saved value does not depend on the order of clicks.
  return PROVIDER_IDS.filter((candidate) =>
    candidate === id ? !enabled : disabledProviderIds.includes(candidate),
  )
}

/**
 * The provider a prompt runs on: the chosen one while it is enabled, else the first enabled
 * one. The choice itself is left as it was, so turning the provider back on restores it.
 */
export function activeProviderId(
  selected: ProviderId,
  disabledProviderIds: ReadonlyArray<ProviderId>,
): ProviderId {
  if (isProviderEnabled(selected, disabledProviderIds)) return selected
  return enabledProviderIds(disabledProviderIds)[0] ?? selected
}
