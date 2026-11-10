import { contextBridge } from 'electron'
import { type AdamantApi } from '@adamant/shared'
import { activityApi } from './domains/activity'
import { appApi } from './domains/app'
import { authApi } from './domains/auth'
import { runsApi } from './domains/runs'
import { settingsApi } from './domains/settings'
import { windowApi } from './domains/window'

/**
 * The only bridge between the renderer and Node. Each method is an explicit,
 * typed call — `ipcRenderer` itself is deliberately never handed across, and
 * listeners receive the payload, never the IPC event. One file per domain;
 * `AdamantApi` makes a missing method a type error here.
 */
const api: AdamantApi = {
  ...appApi,
  ...authApi,
  ...runsApi,
  ...settingsApi,
  ...activityApi,
  ...windowApi,
}

contextBridge.exposeInMainWorld('adamant', api)
