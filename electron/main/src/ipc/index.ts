import { registerActivityIpc } from './activity'
import { registerAppIpc } from './app'
import { registerAuthIpc } from './auth'
import { registerProvidersIpc } from './providers'
import { registerRunsIpc } from './runs'
import { registerSettingsIpc } from './settings'
import { registerTrayIpc } from './tray'
import { registerWindowIpc } from './window'
import { registerWorkspacesIpc } from './workspaces'
import { registerTerminalIpc } from './terminal'
import { registerBrowserIpc } from './browser'
import { registerFilesIpc } from './files'
import { registerGithubIpc } from './github'
import { registerNotifyIpc } from './notify'

export function registerIpcHandlers(): void {
  registerAppIpc()
  registerAuthIpc()
  registerRunsIpc()
  registerSettingsIpc()
  registerActivityIpc()
  registerWindowIpc()
  registerProvidersIpc()
  registerWorkspacesIpc()
  registerTrayIpc()
  registerTerminalIpc()
  registerBrowserIpc()
  registerFilesIpc()
  registerGithubIpc()
  registerNotifyIpc()
}
