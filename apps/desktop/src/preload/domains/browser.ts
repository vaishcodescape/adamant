import { ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type BrowserTab,
  type BrowserTabOpened,
} from '@adamant/desktop-contract'

export const browserApi: Pick<
  AdamantApi,
  | 'listBrowserTabs'
  | 'createBrowserTab'
  | 'closeBrowserTab'
  | 'navigateBrowserTab'
  | 'commandBrowserTab'
  | 'setBrowserTabBounds'
  | 'captureBrowserTab'
  | 'onBrowserTabsChanged'
  | 'onBrowserTabOpened'
> = {
  listBrowserTabs: () => ipcRenderer.invoke(IpcChannel.BrowserTabsList) as Promise<BrowserTab[]>,
  createBrowserTab: (address) =>
    ipcRenderer.invoke(IpcChannel.BrowserTabCreate, address) as Promise<BrowserTab>,
  closeBrowserTab: (tabId) =>
    ipcRenderer.invoke(IpcChannel.BrowserTabClose, tabId) as Promise<void>,
  navigateBrowserTab: (tabId, address) =>
    ipcRenderer.invoke(IpcChannel.BrowserTabNavigate, tabId, address) as Promise<BrowserTab>,
  commandBrowserTab: (tabId, command) =>
    ipcRenderer.invoke(IpcChannel.BrowserTabCommand, tabId, command) as Promise<void>,
  setBrowserTabBounds: (tabId, bounds) =>
    ipcRenderer.invoke(
      IpcChannel.BrowserTabBounds,
      tabId,
      bounds === null
        ? null
        : { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    ) as Promise<void>,
  captureBrowserTab: (tabId) =>
    ipcRenderer.invoke(IpcChannel.BrowserTabCapture, tabId) as Promise<string | null>,
  onBrowserTabsChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, tabs: BrowserTab[]) => callback(tabs)
    ipcRenderer.on(IpcChannel.BrowserTabsChanged, listener)
    return () => ipcRenderer.removeListener(IpcChannel.BrowserTabsChanged, listener)
  },
  onBrowserTabOpened: (callback) => {
    const listener = (_event: IpcRendererEvent, opened: BrowserTabOpened) => callback(opened)
    ipcRenderer.on(IpcChannel.BrowserTabOpened, listener)
    return () => ipcRenderer.removeListener(IpcChannel.BrowserTabOpened, listener)
  },
}
