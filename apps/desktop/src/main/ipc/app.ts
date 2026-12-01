import { accessSync, constants, statSync } from 'node:fs'
import { cpus, freemem, homedir, totalmem } from 'node:os'
import { app, shell } from 'electron'
import { handle } from './handle'
import {
  IpcChannel,
  LOCAL_SETTINGS_KEYS,
  LOCAL_SETTING_MAX_LENGTH,
  PROVIDER_IDS,
  type AppInfo,
  type ResourceUsage,
} from '@adamant/desktop-contract'
import * as api from '../api-client'
import { savedAppIcon, setAppIcon } from '../app-icon'
import { requireAppIconId } from '../app-icon-id.mjs'
import { logFilePath, readLogTail } from '../log-file'
import { detectProviders, isProviderBinary, providerSearchDirs } from '../providers-detect.mjs'
import { summarizeResourceUsage } from '../resource-usage.mjs'
import { getLocalSettingsSnapshot, setLocalSettingValue } from '../local-settings-file'
import { localSettingEntry } from '../local-settings.mjs'
import { getHardwareAcceleration, setHardwareAcceleration } from '../performance'
import { setSleepBlocked } from '../system-power'
import { requestMicrophoneAccess, transcribeRecording } from '../voice-input'

function isExecutable(path: string): boolean {
  return isProviderBinary(
    path,
    process.platform,
    (file) => statSync(file),
    (file) => accessSync(file, constants.X_OK),
  )
}

export function registerAppIpc(): void {
  handle(IpcChannel.GetAppInfo, (): AppInfo => {
    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        v8: process.versions.v8,
      },
    }
  })

  handle(IpcChannel.GetLocalSettings, () => getLocalSettingsSnapshot())
  // The renderer is untrusted: only known keys, only text, and a size cap per value.
  handle(IpcChannel.SetLocalSettings, (_event, key: unknown, value: unknown) => {
    const entry = localSettingEntry(key, value, LOCAL_SETTINGS_KEYS, LOCAL_SETTING_MAX_LENGTH)
    setLocalSettingValue(entry.key, entry.value)
  })

  handle(IpcChannel.CheckApiHealth, () => api.checkHealth())

  handle(IpcChannel.GetResourceUsage, (): ResourceUsage =>
    summarizeResourceUsage(app.getAppMetrics(), {
      cpuCount: cpus().length,
      totalMemoryBytes: totalmem(),
      freeMemoryBytes: freemem(),
    }),
  )

  // Keyed by the asking window, so two windows compose and a closed one lets go.
  handle(IpcChannel.SetPreventSleep, (event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('preventSleep must be true or false')
    setSleepBlocked(event.sender, enabled)
  })

  handle(IpcChannel.GetHardwareAcceleration, () => getHardwareAcceleration())
  handle(IpcChannel.SetHardwareAcceleration, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('hardwareAcceleration must be true or false')
    return setHardwareAcceleration(enabled)
  })

  handle(IpcChannel.AppIconGet, () => savedAppIcon())
  // The renderer is untrusted: only an id from the fixed list reaches the file system.
  handle(IpcChannel.AppIconSet, (_event, id: unknown) => setAppIcon(requireAppIconId(id)))

  // Voice input in the composer, on every platform: the system is asked for the microphone, and
  // the recording is turned into text here, on the user's OpenRouter key, which never leaves main.
  handle(IpcChannel.MicrophoneRequest, () => requestMicrophoneAccess())
  handle(IpcChannel.VoiceTranscribe, (_event, recording: unknown) => transcribeRecording(recording))

  handle(IpcChannel.GetLogTail, () => readLogTail())
  handle(IpcChannel.RevealLogFile, () => {
    shell.showItemInFolder(logFilePath())
  })

  // Looks for the binaries only; nothing is spawned and no credential is read.
  handle(IpcChannel.ProvidersDetect, () =>
    detectProviders(
      PROVIDER_IDS,
      providerSearchDirs(process.env, homedir(), process.platform),
      process.platform,
      isExecutable,
    ),
  )
}
