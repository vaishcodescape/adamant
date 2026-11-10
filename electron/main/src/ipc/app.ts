import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { app, ipcMain, powerSaveBlocker, shell } from 'electron'
import {
  IpcChannel,
  LOCAL_SETTINGS_KEYS,
  LOCAL_SETTING_MAX_LENGTH,
  PROVIDER_IDS,
  type AppInfo,
  type ResourceUsage,
} from '@adamant/shared'
import * as api from '../api-client'
import { logFilePath, readLogTail } from '../log-file'
import { detectProviders, providerSearchDirs } from '../providers-detect.mjs'
import { getLocalSettingsSnapshot, setLocalSettingValue } from '../local-settings-file'
import { localSettingEntry } from '../local-settings.mjs'

let sleepBlocker: number | null = null

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function registerAppIpc(): void {
  ipcMain.handle(IpcChannel.GetAppInfo, (): AppInfo => {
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

  ipcMain.handle(IpcChannel.GetLocalSettings, () => getLocalSettingsSnapshot())
  // The renderer is untrusted: only known keys, only text, and a size cap per value.
  ipcMain.handle(IpcChannel.SetLocalSettings, (_event, key: unknown, value: unknown) => {
    const entry = localSettingEntry(key, value, LOCAL_SETTINGS_KEYS, LOCAL_SETTING_MAX_LENGTH)
    setLocalSettingValue(entry.key, entry.value)
  })

  ipcMain.handle(IpcChannel.CheckApiHealth, () => api.checkHealth())

  ipcMain.handle(IpcChannel.GetResourceUsage, (): ResourceUsage => {
    const metrics = app.getAppMetrics()
    return {
      cpuPercent: metrics.reduce((sum, metric) => sum + metric.cpu.percentCPUUsage, 0),
      // `workingSetSize` is in kilobytes.
      memoryBytes: metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize * 1024, 0),
      processCount: metrics.length,
    }
  })

  ipcMain.handle(IpcChannel.SetPreventSleep, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('preventSleep must be true or false')
    if (enabled && sleepBlocker === null) {
      sleepBlocker = powerSaveBlocker.start('prevent-app-suspension')
    } else if (!enabled && sleepBlocker !== null) {
      powerSaveBlocker.stop(sleepBlocker)
      sleepBlocker = null
    }
  })

  ipcMain.handle(IpcChannel.GetLogTail, () => readLogTail())
  ipcMain.handle(IpcChannel.RevealLogFile, () => {
    shell.showItemInFolder(logFilePath())
  })

  // Looks for the binaries only; nothing is spawned and no credential is read.
  ipcMain.handle(IpcChannel.ProvidersDetect, () =>
    detectProviders(
      PROVIDER_IDS,
      providerSearchDirs(process.env, homedir(), process.platform),
      process.platform,
      isExecutable,
    ),
  )
}
