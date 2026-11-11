import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import {
  app,
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { IpcChannel } from '@adamant/shared'
import {
  matchAllowedCwd,
  reusedTerminalIdArgument,
  shellIdArgument,
  terminalArgsArgument,
  terminalCwdArgument,
  terminalEnvArgument,
  terminalEnvironment,
  terminalIdArgument,
  terminalSizeArgument,
  terminalTitleArgument,
  terminalWriteArgument,
} from '../terminal/rules.mjs'
import {
  ackTerminalData,
  attachTerminal,
  createTerminal,
  detachOwner,
  detachTerminal,
  disposeAllTerminals,
  disposeOwner,
  killTerminal,
  listTerminals,
  renameTerminal,
  resizeTerminal,
  restartTerminal,
  setTerminalSink,
  writeTerminal,
  type TerminalLaunch,
} from '../terminal/service'
import { defaultShellArgs, resolveShell } from '../terminal/shells.mjs'
import { detectInstalledShells, isDirectory } from '../terminal/system'
import { listWorkspaces, listWorktrees } from '../workspaces'

const DEFAULT_SIZE = { cols: 80, rows: 24 }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// The windows that have asked for terminals, by web contents id.
const owners = new Map<number, WebContents>()

/**
 * The window a terminal request came from, or null. A terminal is a shell as the user, so only
 * a window's own page may ask for one: a page shown inside the window (a browser tab, a
 * webview, DevTools) is never such a sender, whatever script it runs.
 */
function ownerOf(sender: WebContents): number | null {
  if (sender.isDestroyed()) return null
  const isAppWindow = BrowserWindow.getAllWindows().some(
    (window) => window.webContents.id === sender.id,
  )
  if (!isAppWindow) return null
  if (!owners.has(sender.id)) {
    const id = sender.id
    owners.set(id, sender)
    // The window's shells end with the window.
    sender.once('destroyed', () => {
      owners.delete(id)
      disposeOwner(id)
    })
    // A reloaded or crashed page has no panes left to draw output or to confirm it.
    sender.on('did-navigate', () => detachOwner(id))
    sender.on('render-process-gone', () => detachOwner(id))
  }
  return sender.id
}

function requireOwner(event: IpcMainInvokeEvent): number {
  const ownerId = ownerOf(event.sender)
  if (ownerId === null) throw new Error('Terminals are only available in the app window.')
  return ownerId
}

function sendTo(ownerId: number, channel: IpcChannel, payload: unknown): void {
  const contents = owners.get(ownerId)
  if (contents === undefined || contents.isDestroyed()) return
  contents.send(channel, payload)
}

/**
 * Where the shell starts: main's own copy of the home folder, a saved folder or one of its
 * worktrees, whichever the request names exactly. Anything else is refused.
 */
async function allowedCwd(requested: string | null): Promise<string> {
  const home = homedir()
  if (requested === null) return home
  let allowed = matchAllowedCwd(requested, [home])
  if (allowed === null) {
    const workspaces = await listWorkspaces()
    allowed = matchAllowedCwd(
      requested,
      workspaces.map((workspace) => workspace.path),
    )
  }
  if (allowed === null) {
    // Listing worktrees asks git about each one, so it is the last place looked.
    const listing = await listWorktrees()
    allowed = matchAllowedCwd(
      requested,
      listing.groups.flatMap((group) => group.worktrees.map((worktree) => worktree.path)),
    )
  }
  if (allowed === null) {
    throw new Error(
      'A terminal can start in your home folder, one of your folders, or one of their worktrees.',
    )
  }
  if (!isDirectory(allowed)) throw new Error('That folder no longer exists.')
  return allowed
}

/**
 * Turns a request into what a shell is started with. The program is looked up by id in a fresh
 * detection, so the renderer never supplies a path to run; the folder is matched against what
 * main already knows; the environment is the user's own with Settings' additions.
 */
async function terminalLaunch(request: unknown): Promise<TerminalLaunch> {
  if (!isRecord(request)) throw new Error('Invalid terminal request')
  const id = reusedTerminalIdArgument(request.id)
  const title = terminalTitleArgument(request.title)
  const shellId = shellIdArgument(request.shellId)
  const args = terminalArgsArgument(request.args)
  const extraEnv = terminalEnvArgument(request.env)
  const size = terminalSizeArgument(request.cols, request.rows) ?? DEFAULT_SIZE
  const cwd = await allowedCwd(terminalCwdArgument(request.cwd, isAbsolute))

  const shell = resolveShell(detectInstalledShells(), shellId)
  if (shell === null) {
    throw new Error(
      shellId === null
        ? 'Adamant could not find a shell on this computer.'
        : 'The shell chosen in Settings is no longer on this computer. Choose another one there.',
    )
  }
  return {
    id,
    title,
    shellPath: shell.path,
    args: args ?? defaultShellArgs(shell.path, process.platform),
    env: terminalEnvironment({
      base: process.env,
      extra: extraEnv,
      platform: process.platform,
      locale: app.getLocale(),
      appVersion: app.getVersion(),
    }),
    cwd,
    cols: size.cols,
    rows: size.rows,
  }
}

/**
 * A one-way message has nobody to report to, and a throw in its listener would surface as an
 * uncaught exception in main. Whatever cannot be made sense of is dropped.
 */
function oneWay(
  event: IpcMainEvent,
  terminalId: unknown,
  act: (ownerId: number, id: string) => void,
) {
  const ownerId = ownerOf(event.sender)
  if (ownerId === null || typeof terminalId !== 'string') return
  try {
    act(ownerId, terminalIdArgument(terminalId))
  } catch (cause) {
    console.error('A terminal message could not be handled', cause)
  }
}

export function registerTerminalIpc(): void {
  setTerminalSink({
    data: (ownerId, event) => sendTo(ownerId, IpcChannel.TerminalData, event),
    changed: (ownerId, terminals) => sendTo(ownerId, IpcChannel.TerminalsChanged, terminals),
  })
  app.on('will-quit', disposeAllTerminals)

  // Read-only, and what it returns is where main found each program, not something to run.
  ipcMain.handle(IpcChannel.ShellsList, () => detectInstalledShells())

  ipcMain.handle(IpcChannel.TerminalsList, (event) => listTerminals(requireOwner(event)))
  ipcMain.handle(IpcChannel.TerminalCreate, async (event, request: unknown) => {
    const ownerId = requireOwner(event)
    return createTerminal(ownerId, await terminalLaunch(request))
  })
  ipcMain.handle(IpcChannel.TerminalKill, (event, terminalId: unknown) => {
    killTerminal(requireOwner(event), terminalIdArgument(terminalId))
  })
  ipcMain.handle(IpcChannel.TerminalRestart, (event, terminalId: unknown) =>
    restartTerminal(requireOwner(event), terminalIdArgument(terminalId)),
  )
  ipcMain.handle(IpcChannel.TerminalRename, (event, terminalId: unknown, title: unknown) =>
    renameTerminal(
      requireOwner(event),
      terminalIdArgument(terminalId),
      terminalTitleArgument(title),
    ),
  )
  ipcMain.handle(IpcChannel.TerminalAttach, (event, terminalId: unknown) =>
    attachTerminal(requireOwner(event), terminalIdArgument(terminalId)),
  )

  ipcMain.on(IpcChannel.TerminalDetach, (event, terminalId: unknown) => {
    oneWay(event, terminalId, detachTerminal)
  })
  ipcMain.on(IpcChannel.TerminalWrite, (event, terminalId: unknown, data: unknown) => {
    const input = terminalWriteArgument(data)
    if (input === null) return
    oneWay(event, terminalId, (ownerId, id) => writeTerminal(ownerId, id, input))
  })
  ipcMain.on(
    IpcChannel.TerminalResize,
    (event, terminalId: unknown, cols: unknown, rows: unknown) => {
      const size = terminalSizeArgument(cols, rows)
      if (size === null) return
      oneWay(event, terminalId, (ownerId, id) => resizeTerminal(ownerId, id, size.cols, size.rows))
    },
  )
  ipcMain.on(IpcChannel.TerminalAck, (event, terminalId: unknown, length: unknown) => {
    if (typeof length !== 'number' || !Number.isFinite(length) || length <= 0) return
    oneWay(event, terminalId, (ownerId, id) => ackTerminalData(ownerId, id, length))
  })
}
