import { BrowserWindow, ipcMain } from 'electron'
import { IpcChannel } from '@adamant/desktop-contract'
import { setWorkspaceApprovalAsk } from '../workspace-edit'

const pending = new Map<string, (decision: 'allow' | 'deny') => void>()
const TIMEOUT_MS = 120_000

/** The renderer can only answer a request main already sent. Anything else is declined. */
export function registerAgentApprovalIpc(): void {
  setWorkspaceApprovalAsk((request) => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!window) return Promise.resolve('deny')
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(request.id)
        resolve('deny')
      }, TIMEOUT_MS)
      pending.set(request.id, (decision) => {
        clearTimeout(timer)
        resolve(decision)
      })
      window.webContents.send(IpcChannel.AgentApprovalRequest, request)
    })
  })

  ipcMain.handle(IpcChannel.AgentApprovalRespond, (_event, response: unknown) => {
    if (typeof response !== 'object' || response === null) return
    const id = 'id' in response && typeof response.id === 'string' ? response.id : ''
    const decision =
      'decision' in response && response.decision === 'allow' ? 'allow' : ('deny' as const)
    const settle = pending.get(id)
    pending.delete(id)
    settle?.(decision)
  })
}
