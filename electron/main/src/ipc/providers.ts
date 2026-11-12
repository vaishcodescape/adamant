import { handle } from './handle'
import { IpcChannel, type ProviderUsage } from '@adamant/shared'
import { readProviderUsage } from '../provider-usage-reader'
import {
  addProviderProfile,
  cancelProviderSignIn,
  listProviderModels,
  listProviderProfiles,
  removeProviderProfile,
  selectProviderProfile,
  setProviderApiKey,
  signInProviderProfile,
  submitProviderSignInCode,
  updateProviderProfile,
} from '../provider-profiles'

export function registerProvidersIpc(): void {
  // Takes nothing from the renderer, so there is no argument to validate: which files are read
  // is decided in main alone. It reads the CLIs' own usage files, never a credential.
  handle(IpcChannel.ProvidersUsage, (): Promise<ProviderUsage[]> => readProviderUsage())

  // Every argument below is checked in provider-profiles before it reaches a file or a process:
  // provider ids against the fixed list, account ids against the saved accounts, labels, codes
  // and keys by shape. No handler returns a credential.
  handle(IpcChannel.ProvidersModels, (_event, providerId: unknown, profileId: unknown) =>
    listProviderModels(providerId, profileId),
  )
  handle(IpcChannel.ProviderProfilesList, () => listProviderProfiles())
  handle(IpcChannel.ProviderProfileAdd, (_event, providerId: unknown, label: unknown) =>
    addProviderProfile(providerId, label),
  )
  handle(IpcChannel.ProviderProfileSignIn, (_event, profileId: unknown) =>
    signInProviderProfile(profileId),
  )
  handle(IpcChannel.ProviderProfileSubmitCode, (_event, profileId: unknown, code: unknown) =>
    submitProviderSignInCode(profileId, code),
  )
  handle(IpcChannel.ProviderProfileCancelSignIn, (_event, profileId: unknown) =>
    cancelProviderSignIn(profileId),
  )
  handle(IpcChannel.ProviderProfileSetApiKey, (_event, profileId: unknown, key: unknown) =>
    setProviderApiKey(profileId, key),
  )
  handle(IpcChannel.ProviderProfileUpdate, (_event, profileId: unknown, patch: unknown) =>
    updateProviderProfile(profileId, patch),
  )
  handle(IpcChannel.ProviderProfileRemove, (_event, profileId: unknown) =>
    removeProviderProfile(profileId),
  )
  handle(IpcChannel.ProviderProfileSelect, (_event, providerId: unknown, profileId: unknown) =>
    selectProviderProfile(providerId, profileId),
  )
}
