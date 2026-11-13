import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { PublicError } from '../../../../../packages/contract/src/errors.ts'
import { handle } from './handle'
import {
  IpcChannel,
  type BrowserTabBounds,
  type BrowserTabCommand,
} from '@adamant/desktop-contract'
import { BROWSER_ADDRESS_MAX_LENGTH } from '../browser/address.mjs'
import { boundsArgument } from '../browser/bounds.mjs'
import {
  captureTab,
  closeTab,
  commandTab,
  installBrowserTabs,
  listTabs,
  navigateTab,
  openTab,
  setTabBounds,
} from '../browser/tabs'

const TAB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const COMMANDS: readonly BrowserTabCommand[] = ['back', 'forward', 'reload', 'stop']

/**
 * The window a call came from. Only the window's own page may drive tabs: a page inside a tab
 * has no bridge to call with, and if one ever reached a channel it would not be that sender.
 */
function callerWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (window === null || window.webContents !== event.sender) {
    throw new Error('Browser tabs are not available here.')
  }
  return window
}

// The renderer is untrusted: these settle the shape. Whether a tab exists and belongs to the
// calling window, and whether an address may be loaded, is decided in browser/tabs.ts.
function tabIdArgument(value: unknown): string {
  if (typeof value !== 'string' || !TAB_ID.test(value)) throw new Error('Invalid browser tab')
  return value
}

function addressArgument(value: unknown): string {
  if (typeof value !== 'string' || value.length > BROWSER_ADDRESS_MAX_LENGTH) {
    throw new PublicError('invalid', 'Enter a web address, such as github.com or localhost:3000.')
  }
  return value
}

function commandArgument(value: unknown): BrowserTabCommand {
  const command = COMMANDS.find((candidate) => candidate === value)
  if (command === undefined) throw new Error('Invalid browser command')
  return command
}

function boundsOrNullArgument(value: unknown): BrowserTabBounds | null {
  if (value === null) return null
  const bounds = boundsArgument(value)
  if (bounds === null) throw new Error('Invalid browser bounds')
  return bounds
}

export function registerBrowserIpc(): void {
  installBrowserTabs()

  handle(IpcChannel.BrowserTabsList, (event) => listTabs(callerWindow(event)))
  handle(IpcChannel.BrowserTabCreate, (event, address: unknown) =>
    openTab(callerWindow(event), address === null ? null : addressArgument(address)),
  )
  handle(IpcChannel.BrowserTabClose, (event, tabId: unknown) => {
    closeTab(callerWindow(event), tabIdArgument(tabId))
  })
  handle(IpcChannel.BrowserTabNavigate, (event, tabId: unknown, address: unknown) =>
    navigateTab(callerWindow(event), tabIdArgument(tabId), addressArgument(address)),
  )
  handle(IpcChannel.BrowserTabCommand, (event, tabId: unknown, command: unknown) => {
    commandTab(callerWindow(event), tabIdArgument(tabId), commandArgument(command))
  })
  handle(IpcChannel.BrowserTabBounds, (event, tabId: unknown, bounds: unknown) => {
    setTabBounds(callerWindow(event), tabIdArgument(tabId), boundsOrNullArgument(bounds))
  })
  handle(IpcChannel.BrowserTabCapture, (event, tabId: unknown) =>
    captureTab(callerWindow(event), tabIdArgument(tabId)),
  )
}
