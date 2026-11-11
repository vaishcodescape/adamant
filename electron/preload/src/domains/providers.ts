import { ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type ProviderModelList,
  type ProviderProfilesSnapshot,
  type ProviderUsage,
} from '@adamant/shared'

export const providersApi: Pick<
  AdamantApi,
  | 'getProviderUsage'
  | 'listProviderModels'
  | 'listProviderProfiles'
  | 'onProviderProfilesChanged'
  | 'addProviderProfile'
  | 'signInProviderProfile'
  | 'submitProviderSignInCode'
  | 'cancelProviderSignIn'
  | 'setProviderApiKey'
  | 'updateProviderProfile'
  | 'removeProviderProfile'
  | 'selectProviderProfile'
> = {
  getProviderUsage: () => ipcRenderer.invoke(IpcChannel.ProvidersUsage) as Promise<ProviderUsage[]>,
  listProviderModels: (providerId, profileId) =>
    ipcRenderer.invoke(
      IpcChannel.ProvidersModels,
      providerId,
      profileId,
    ) as Promise<ProviderModelList>,
  listProviderProfiles: () =>
    ipcRenderer.invoke(IpcChannel.ProviderProfilesList) as Promise<ProviderProfilesSnapshot>,
  onProviderProfilesChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, snapshot: ProviderProfilesSnapshot) =>
      callback(snapshot)
    ipcRenderer.on(IpcChannel.ProviderProfilesChanged, listener)
    return () => ipcRenderer.removeListener(IpcChannel.ProviderProfilesChanged, listener)
  },
  addProviderProfile: (providerId, label) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileAdd,
      providerId,
      label,
    ) as Promise<ProviderProfilesSnapshot>,
  signInProviderProfile: (profileId) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileSignIn,
      profileId,
    ) as Promise<ProviderProfilesSnapshot>,
  submitProviderSignInCode: (profileId, code) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileSubmitCode,
      profileId,
      code,
    ) as Promise<ProviderProfilesSnapshot>,
  cancelProviderSignIn: (profileId) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileCancelSignIn,
      profileId,
    ) as Promise<ProviderProfilesSnapshot>,
  setProviderApiKey: (profileId, apiKey) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileSetApiKey,
      profileId,
      apiKey,
    ) as Promise<ProviderProfilesSnapshot>,
  updateProviderProfile: (profileId, patch) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileUpdate,
      profileId,
      patch,
    ) as Promise<ProviderProfilesSnapshot>,
  removeProviderProfile: (profileId) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileRemove,
      profileId,
    ) as Promise<ProviderProfilesSnapshot>,
  selectProviderProfile: (providerId, profileId) =>
    ipcRenderer.invoke(
      IpcChannel.ProviderProfileSelect,
      providerId,
      profileId,
    ) as Promise<ProviderProfilesSnapshot>,
}
