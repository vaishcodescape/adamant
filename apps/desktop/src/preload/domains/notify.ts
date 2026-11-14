import { ipcRenderer, type IpcRendererEvent } from 'electron'
import { IpcChannel, type AdamantApi, type NotificationActivation } from '@adamant/desktop-contract'

export const notifyApi: Pick<
  AdamantApi,
  'showNotification' | 'onNotificationActivated' | 'openNotificationSettings'
> = {
  showNotification: (notification) =>
    ipcRenderer.invoke(IpcChannel.NotifyShow, notification) as Promise<boolean>,
  onNotificationActivated: (callback) => {
    const listener = (_event: IpcRendererEvent, activation: NotificationActivation) =>
      callback(activation)
    ipcRenderer.on(IpcChannel.NotifyActivated, listener)
    // Tells main there is someone to hear a click now. One made while the window was closed or
    // still loading is held in main until this arrives.
    ipcRenderer.send(IpcChannel.NotifyReady)
    return () => ipcRenderer.removeListener(IpcChannel.NotifyActivated, listener)
  },
  openNotificationSettings: () =>
    ipcRenderer.invoke(IpcChannel.NotifyOpenSystemSettings) as Promise<boolean>,
}
