import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { PublicError, publicMessage } from '../../../../../packages/contract/src/errors.ts'

const FALLBACK = 'Something went wrong. Try again.'

/**
 * `ipcMain.handle`, with the one error boundary between main and the renderer. A failure the
 * renderer may show is a `PublicError` or a message with nothing of our infrastructure in it;
 * anything else is logged in full and goes on with its endpoints taken out. Stacks and causes
 * stay in main: Electron sends the renderer only the message, and this decides what it is.
 */
export function handle(
  channel: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each channel checks its own arguments
  listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown,
): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    try {
      return await listener(event, ...args)
    } catch (error) {
      if (!(error instanceof PublicError)) console.error(`[ipc] ${channel} failed:`, error)
      throw new Error(publicMessage(error, FALLBACK), { cause: error })
    }
  })
}
