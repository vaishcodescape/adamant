import { contextBridge } from 'electron'
import { type AdamantApi } from '@adamant/desktop-contract'
import { activityApi } from './domains/activity'
import { appApi } from './domains/app'
import { authApi } from './domains/auth'
import { providersApi } from './domains/providers'
import { runsApi } from './domains/runs'
import { settingsApi } from './domains/settings'
import { trayApi } from './domains/tray'
import { windowApi } from './domains/window'
import { workspacesApi } from './domains/workspaces'
import { terminalApi } from './domains/terminal'
import { browserApi } from './domains/browser'
import { filesApi } from './domains/files'
import { githubApi } from './domains/github'
import { notifyApi } from './domains/notify'
import { localHostApi } from './domains/local-host'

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
  ...providersApi,
  ...workspacesApi,
  ...trayApi,
  ...terminalApi,
  ...browserApi,
  ...filesApi,
  ...githubApi,
  ...notifyApi,
  ...localHostApi,
}

contextBridge.exposeInMainWorld('adamant', api)
