import { ipcRenderer } from 'electron'
import { IpcChannel, type AdamantApi, type ProviderUsage } from '@adamant/shared'

export const providersApi: Pick<AdamantApi, 'getProviderUsage'> = {
  getProviderUsage: () => ipcRenderer.invoke(IpcChannel.ProvidersUsage) as Promise<ProviderUsage[]>,
}
