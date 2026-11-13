import { ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type TerminalDataEvent,
  type TerminalInfo,
  type TerminalSnapshot,
} from '@adamant/desktop-contract'

export const terminalApi: Pick<
  AdamantApi,
  | 'listTerminals'
  | 'createTerminal'
  | 'killTerminal'
  | 'restartTerminal'
  | 'renameTerminal'
  | 'attachTerminal'
  | 'detachTerminal'
  | 'writeTerminal'
  | 'resizeTerminal'
  | 'ackTerminalData'
  | 'onTerminalData'
  | 'onTerminalsChanged'
> = {
  listTerminals: () => ipcRenderer.invoke(IpcChannel.TerminalsList) as Promise<TerminalInfo[]>,
  createTerminal: (request) =>
    ipcRenderer.invoke(IpcChannel.TerminalCreate, {
      id: request.id,
      title: request.title,
      cwd: request.cwd,
      shellId: request.shellId,
      args: request.args,
      env: request.env,
      cols: request.cols,
      rows: request.rows,
    }) as Promise<TerminalInfo>,
  killTerminal: (terminalId) =>
    ipcRenderer.invoke(IpcChannel.TerminalKill, terminalId) as Promise<void>,
  restartTerminal: (terminalId) =>
    ipcRenderer.invoke(IpcChannel.TerminalRestart, terminalId) as Promise<TerminalInfo>,
  renameTerminal: (terminalId, title) =>
    ipcRenderer.invoke(IpcChannel.TerminalRename, terminalId, title) as Promise<TerminalInfo>,
  attachTerminal: (terminalId) =>
    ipcRenderer.invoke(IpcChannel.TerminalAttach, terminalId) as Promise<TerminalSnapshot>,
  // One-way from here down: these run on every keystroke, drag and batch of output, and nothing
  // waits on an answer. Main drops whatever it cannot make sense of.
  detachTerminal: (terminalId) => ipcRenderer.send(IpcChannel.TerminalDetach, terminalId),
  writeTerminal: (terminalId, data) => ipcRenderer.send(IpcChannel.TerminalWrite, terminalId, data),
  resizeTerminal: (terminalId, cols, rows) =>
    ipcRenderer.send(IpcChannel.TerminalResize, terminalId, cols, rows),
  ackTerminalData: (terminalId, length) =>
    ipcRenderer.send(IpcChannel.TerminalAck, terminalId, length),
  onTerminalData: (callback) => {
    const listener = (_event: IpcRendererEvent, data: TerminalDataEvent) => callback(data)
    ipcRenderer.on(IpcChannel.TerminalData, listener)
    return () => ipcRenderer.removeListener(IpcChannel.TerminalData, listener)
  },
  onTerminalsChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, terminals: TerminalInfo[]) => callback(terminals)
    ipcRenderer.on(IpcChannel.TerminalsChanged, listener)
    return () => ipcRenderer.removeListener(IpcChannel.TerminalsChanged, listener)
  },
}
