import { handle } from './handle'
import {
  IpcChannel,
  PROVIDER_IDS,
  type ProviderId,
  type ProviderUsage,
  type SlashCommand,
} from '@adamant/desktop-contract'
import { readProviderUsage } from '../provider-usage-reader'
import { listSlashCommands } from '../slash-commands'
import { getWorkspaceFolder } from '../workspace-files'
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

const isProviderId = (value: unknown): value is ProviderId =>
  PROVIDER_IDS.some((id) => id === value)

export function registerProvidersIpc(): void {
  // The renderer chooses only whether to read again now. Which files are read and which CLI
  // commands run is decided in main alone; neither reads a credential.
  handle(IpcChannel.ProvidersUsage, (_event, options: unknown): Promise<ProviderUsage[]> => {
    const force =
      typeof options === 'object' &&
      options !== null &&
      'force' in options &&
      (options as { force: unknown }).force === true
    return readProviderUsage({ force })
  })

  // The folder must be one the user added (or none, for their own commands only); the provider
  // one of the fixed list. Which folders are read is decided in main.
  handle(
    IpcChannel.SlashCommandsList,
    async (_event, request: unknown): Promise<SlashCommand[]> => {
      if (typeof request !== 'object' || request === null) throw new Error('Invalid request')
      const { folderPath, provider } = request as { folderPath?: unknown; provider?: unknown }
      if (!isProviderId(provider)) throw new Error('Invalid provider')
      if (folderPath === null) return listSlashCommands(null, provider)
      if (typeof folderPath !== 'string' || folderPath.length === 0 || folderPath.length > 4096)
        throw new Error('Invalid folder')
      const folder = await getWorkspaceFolder(folderPath)
      return listSlashCommands(folder.path, provider)
    },
  )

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
