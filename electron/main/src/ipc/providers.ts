import { ipcMain } from 'electron'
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
  ipcMain.handle(IpcChannel.ProvidersUsage, (): Promise<ProviderUsage[]> => readProviderUsage())

  // Every argument below is checked in provider-profiles before it reaches a file or a process:
  // provider ids against the fixed list, account ids against the saved accounts, labels, codes
  // and keys by shape. No handler returns a credential.
  ipcMain.handle(IpcChannel.ProvidersModels, (_event, providerId: unknown, profileId: unknown) =>
    listProviderModels(providerId, profileId),
  )
  ipcMain.handle(IpcChannel.ProviderProfilesList, () => listProviderProfiles())
  ipcMain.handle(IpcChannel.ProviderProfileAdd, (_event, providerId: unknown, label: unknown) =>
    addProviderProfile(providerId, label),
  )
  ipcMain.handle(IpcChannel.ProviderProfileSignIn, (_event, profileId: unknown) =>
    signInProviderProfile(profileId),
  )
  ipcMain.handle(
    IpcChannel.ProviderProfileSubmitCode,
    (_event, profileId: unknown, code: unknown) => submitProviderSignInCode(profileId, code),
  )
  ipcMain.handle(IpcChannel.ProviderProfileCancelSignIn, (_event, profileId: unknown) =>
    cancelProviderSignIn(profileId),
  )
  ipcMain.handle(IpcChannel.ProviderProfileSetApiKey, (_event, profileId: unknown, key: unknown) =>
    setProviderApiKey(profileId, key),
  )
  ipcMain.handle(IpcChannel.ProviderProfileUpdate, (_event, profileId: unknown, patch: unknown) =>
    updateProviderProfile(profileId, patch),
  )
  ipcMain.handle(IpcChannel.ProviderProfileRemove, (_event, profileId: unknown) =>
    removeProviderProfile(profileId),
  )
  ipcMain.handle(
    IpcChannel.ProviderProfileSelect,
    (_event, providerId: unknown, profileId: unknown) =>
      selectProviderProfile(providerId, profileId),
  )
}
