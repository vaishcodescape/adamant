import { registerActivityIpc } from './activity'
import { registerAppIpc } from './app'
import { registerAuthIpc } from './auth'
import { registerRunsIpc } from './runs'
import { registerSettingsIpc } from './settings'
import { registerWindowIpc } from './window'

export function registerIpcHandlers(): void {
  registerAppIpc()
  registerAuthIpc()
  registerRunsIpc()
  registerSettingsIpc()
  registerActivityIpc()
  registerWindowIpc()
}
