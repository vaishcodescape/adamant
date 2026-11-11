import { ipcMain } from 'electron'
import { IpcChannel, type ProviderUsage } from '@adamant/shared'
import { readProviderUsage } from '../provider-usage-reader'

export function registerProvidersIpc(): void {
  // Takes nothing from the renderer, so there is no argument to validate: which files are read
  // is decided in main alone. It reads the CLIs' own usage files, never a credential.
  ipcMain.handle(IpcChannel.ProvidersUsage, (): Promise<ProviderUsage[]> => readProviderUsage())
}
