import { type LocalHostClient } from '../local-host-client'
import { registerActivityIpc } from './activity'
import { registerAppIpc } from './app'
import { registerAuthIpc } from './auth'
import { registerAgentApprovalIpc } from './agent-approval'
import { registerLocalHostIpc } from './local-host'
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

export function registerIpcHandlers(host: Pick<LocalHostClient, 'request'>): void {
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
  registerAgentApprovalIpc()
  registerLocalHostIpc(host)
}
