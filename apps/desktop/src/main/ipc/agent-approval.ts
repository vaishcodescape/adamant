import { BrowserWindow, ipcMain } from 'electron'
import { IpcChannel } from '@adamant/desktop-contract'
import { type ApprovalDecision } from '../../../../../packages/contract/src/workspace-sessions.ts'
import { setWorkspaceApprovalAsk } from '../workspace-edit'

const pending = new Map<
  string,
  { senderId: number; settle: (decision: ApprovalDecision) => void }
>()
const TIMEOUT_MS = 120_000

/** The renderer can only answer a request main already sent. Anything else is declined. */
export function registerAgentApprovalIpc(): void {
  setWorkspaceApprovalAsk((request, signal) => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!window || signal?.aborted) return Promise.resolve('cancel')
    const sender = window.webContents
    return new Promise((resolve) => {
      const settle = (decision: ApprovalDecision) => {
        pending.delete(request.id)
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        sender.removeListener('destroyed', cancel)
        resolve(decision)
      }
      const cancel = () => settle('cancel')
      const timer = setTimeout(cancel, TIMEOUT_MS)
      pending.set(request.id, { senderId: sender.id, settle })
      signal?.addEventListener('abort', cancel, { once: true })
      sender.once('destroyed', cancel)
      try {
        sender.send(IpcChannel.AgentApprovalRequest, request)
      } catch {
        cancel()
      }
    })
  })

  ipcMain.handle(IpcChannel.AgentApprovalRespond, (event, response: unknown) => {
    if (typeof response !== 'object' || response === null) return
    const id = 'id' in response && typeof response.id === 'string' ? response.id : ''
    const decision =
      'decision' in response && response.decision === 'allow' ? 'allow' : ('deny' as const)
    const request = pending.get(id)
    if (request?.senderId === event.sender.id) request.settle(decision)
  })
}
