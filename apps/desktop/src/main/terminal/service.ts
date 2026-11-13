import { randomUUID } from 'node:crypto'
// `import type`, not an inline `type` name: an all-inline import would still load the native
// module when the app starts, and it must not load before a terminal is asked for.
import type * as NodePty from '@lydell/node-pty'
import {
  TERMINAL_LIMIT,
  type TerminalDataEvent,
  type TerminalInfo,
  type TerminalSnapshot,
} from '@adamant/desktop-contract'
import {
  FLOW_HIGH_WATER,
  FLOW_LOW_WATER,
  OUTPUT_BATCH_INTERVAL_MS,
  SCROLLBACK_MAX_LENGTH,
  createFlowControl,
  createOutputBatcher,
  createScrollback,
  type BatchClock,
  type FlowControl,
  type OutputBatcher,
  type Scrollback,
} from './output.mjs'
import { shellName } from './shells.mjs'
import { isDirectory, readProcessCwd } from './system'
import { createCwdScanner, foregroundProcessName, type CwdScanner } from './tracking.mjs'

/**
 * The shells themselves: one PTY per terminal, owned by the window that asked for it. Every
 * function takes the asking window's id and only ever finds that window's terminals, so one
 * window cannot read, type into or end another's. What runs, where, and with which
 * environment is decided before anything reaches this file (`ipc/terminal.ts`).
 */

/** Everything a shell is started with. All of it is main's own: see `ipc/terminal.ts`. */
export interface TerminalLaunch {
  /** An id to take up again, or null for a fresh one. */
  id: string | null
  title: string | null
  shellPath: string
  args: string[]
  env: Record<string, string>
  cwd: string
  cols: number
  rows: number
}

/** Where output and list changes go. Main hands in the window; tests could hand in anything. */
export interface TerminalSink {
  data(ownerId: number, event: TerminalDataEvent): void
  changed(ownerId: number, terminals: TerminalInfo[]): void
}

type IPty = NodePty.IPty
type SpawnPty = typeof NodePty.spawn

interface TerminalRecord {
  readonly id: string
  readonly ownerId: number
  readonly launch: TerminalLaunch
  readonly createdAt: number
  readonly scrollback: Scrollback
  readonly batcher: OutputBatcher
  readonly flow: FlowControl
  title: string | null
  cwd: string
  process: string | null
  cols: number
  rows: number
  exit: { code: number; signal: number | null } | null
  /** Null once the shell has exited, been replaced or been removed. */
  pty: IPty | null
  /** A pane is drawing this terminal, so its output is sent as well as kept. */
  attached: boolean
  cwdScanner: CwdScanner
  /** The shell says where it is in its own output, so the system is not asked. */
  reportsCwd: boolean
  /** A command has been entered since the folder was last read. */
  cwdStale: boolean
  probeTimer: ReturnType<typeof setTimeout> | null
}

// Long enough for a burst of output to settle, short enough that a name follows `cd` or the
// start of a program without a visible wait.
const PROBE_DELAY_MS = 300
// How long a shell gets to act on a hangup before it is killed outright.
const KILL_GRACE_MS = 1_500
// A full reset, written ahead of a restarted shell so its prompt lands on a clean screen
// whatever mode the last program left the terminal in.
const RESET_SEQUENCE = '\x1bc'

const terminals = new Map<string, TerminalRecord>()
let sink: TerminalSink | null = null

const clock: BatchClock = {
  now: () => performance.now(),
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export function setTerminalSink(next: TerminalSink): void {
  sink = next
}

let ptyModule: Promise<typeof NodePty> | null = null

/**
 * The PTY library is native, so it is loaded on first use and not with the app: a computer it
 * has no binary for still gets everything else, and terminals say why they cannot start.
 */
async function loadSpawn(): Promise<SpawnPty> {
  ptyModule ??= import('@lydell/node-pty')
  try {
    return (await ptyModule).spawn
  } catch (cause) {
    ptyModule = null
    console.error('The PTY library did not load', cause)
    throw new Error('Terminals are not available on this computer.', { cause })
  }
}

function describe(record: TerminalRecord): TerminalInfo {
  return {
    id: record.id,
    title: record.title,
    launchCwd: record.launch.cwd,
    cwd: record.cwd,
    process: record.process,
    shell: shellName(record.launch.shellPath, process.platform),
    status: record.pty === null ? 'exited' : 'running',
    exitCode: record.exit?.code ?? null,
    signal: record.exit?.signal ?? null,
    cols: record.cols,
    rows: record.rows,
    createdAt: record.createdAt,
  }
}

function owned(ownerId: number, terminalId: string): TerminalRecord | null {
  const record = terminals.get(terminalId)
  return record !== undefined && record.ownerId === ownerId ? record : null
}

function requireOwned(ownerId: number, terminalId: string): TerminalRecord {
  const record = owned(ownerId, terminalId)
  if (record === null) throw new Error('That terminal is no longer open.')
  return record
}

/** This window's terminals, oldest first. */
export function listTerminals(ownerId: number): TerminalInfo[] {
  return [...terminals.values()].filter((record) => record.ownerId === ownerId).map(describe)
}

function notify(ownerId: number): void {
  sink?.changed(ownerId, listTerminals(ownerId))
}

function stopProbe(record: TerminalRecord): void {
  if (record.probeTimer === null) return
  clearTimeout(record.probeTimer)
  record.probeTimer = null
}

function readForeground(pty: IPty): string | null {
  try {
    return foregroundProcessName(pty.process, process.platform)
  } catch {
    return null
  }
}

/** Reads what the terminal is called after: the foreground program, and the shell's folder. */
async function probe(record: TerminalRecord): Promise<void> {
  const pty = record.pty
  if (pty === null) return
  let changed = false
  const foreground = readForeground(pty)
  if (foreground !== record.process) {
    record.process = foreground
    changed = true
  }
  // The shell only changes folder between commands, so the system is asked once per command
  // entered, and only once the shell is back in the foreground.
  const atPrompt =
    foreground === null || foreground === shellName(record.launch.shellPath, process.platform)
  if (atPrompt && record.cwdStale && !record.reportsCwd) {
    record.cwdStale = false
    const cwd = await readProcessCwd(pty.pid)
    if (record.pty !== pty) return
    if (cwd !== null && cwd !== record.cwd) {
      record.cwd = cwd
      changed = true
    }
  }
  if (changed) notify(record.ownerId)
}

function scheduleProbe(record: TerminalRecord): void {
  if (record.probeTimer !== null || record.pty === null) return
  record.probeTimer = setTimeout(() => {
    record.probeTimer = null
    void probe(record)
  }, PROBE_DELAY_MS)
}

/** Keeps output for replay and, while a pane is drawing the terminal, queues it to be sent. */
function keepOutput(record: TerminalRecord, chunk: string): void {
  const offset = record.scrollback.endOffset
  record.scrollback.append(chunk)
  if (record.attached) record.batcher.push(chunk, offset)
}

function startShell(record: TerminalRecord, spawn: SpawnPty): void {
  const { launch } = record
  let pty: IPty
  try {
    pty = spawn(launch.shellPath, launch.args, {
      name: 'xterm-256color',
      cols: record.cols,
      rows: record.rows,
      cwd: launch.cwd,
      env: launch.env,
    })
  } catch (cause) {
    console.error(`Could not start ${launch.shellPath}`, cause)
    throw new Error('The shell could not be started.', { cause })
  }

  record.pty = pty
  record.exit = null
  record.process = null
  record.cwd = launch.cwd
  record.reportsCwd = false
  record.cwdStale = true
  record.cwdScanner = createCwdScanner(process.platform)

  // Both listeners outlive the record's use of this PTY (a restart, a removal), so each checks
  // that it is still the one the record holds before touching anything.
  pty.onData((chunk) => {
    if (record.pty !== pty) return
    keepOutput(record, chunk)
    const reported = record.cwdScanner.scan(chunk)
    if (reported !== null) {
      record.reportsCwd = true
      if (reported !== record.cwd) {
        record.cwd = reported
        notify(record.ownerId)
      }
    }
    scheduleProbe(record)
  })
  pty.onExit(({ exitCode, signal }) => {
    if (record.pty !== pty) return
    record.pty = null
    record.exit = { code: exitCode, signal: signal === undefined || signal === 0 ? null : signal }
    record.process = null
    stopProbe(record)
    // The last output goes before the list says the shell has ended.
    record.batcher.flush()
    record.flow.reset()
    notify(record.ownerId)
  })
}

function createRecord(ownerId: number, launch: TerminalLaunch): TerminalRecord {
  const id = launch.id ?? randomUUID()
  const record: TerminalRecord = {
    id,
    ownerId,
    launch,
    createdAt: Date.now(),
    scrollback: createScrollback(SCROLLBACK_MAX_LENGTH),
    batcher: createOutputBatcher({
      intervalMs: OUTPUT_BATCH_INTERVAL_MS,
      clock,
      send: (data, offset) => {
        record.flow.sent(data.length)
        sink?.data(ownerId, { terminalId: id, data, offset })
      },
    }),
    flow: createFlowControl({
      highWater: FLOW_HIGH_WATER,
      lowWater: FLOW_LOW_WATER,
      pause: () => record.pty?.pause(),
      resume: () => record.pty?.resume(),
    }),
    title: launch.title,
    cwd: launch.cwd,
    process: null,
    cols: launch.cols,
    rows: launch.rows,
    exit: null,
    pty: null,
    attached: false,
    cwdScanner: createCwdScanner(process.platform),
    reportsCwd: false,
    cwdStale: true,
    probeTimer: null,
  }
  return record
}

/** Ends a shell: a hangup first, as closing any terminal sends, then a kill if it is ignored. */
function endShell(pty: IPty): void {
  try {
    pty.kill()
  } catch {
    // Already gone.
  }
  // Windows has no signals; its PTY is closed outright by the call above.
  if (process.platform === 'win32') return
  const timer = setTimeout(() => {
    try {
      pty.kill('SIGKILL')
    } catch {
      // Already gone.
    }
  }, KILL_GRACE_MS)
  timer.unref()
  pty.onExit(() => clearTimeout(timer))
}

function remove(record: TerminalRecord): void {
  terminals.delete(record.id)
  stopProbe(record)
  record.attached = false
  record.batcher.dispose()
  const pty = record.pty
  record.pty = null
  if (pty !== null) endShell(pty)
}

/** Makes way for one more terminal, or says there is no room. */
function makeRoom(ownerId: number): void {
  if (terminals.size < TERMINAL_LIMIT) return
  // An exited terminal only holds its last output, so this window's oldest one gives way.
  const exited = [...terminals.values()].find(
    (record) => record.ownerId === ownerId && record.pty === null,
  )
  if (exited === undefined) {
    throw new Error(
      `You can have ${TERMINAL_LIMIT} terminals open at once. Close one to start another.`,
    )
  }
  remove(exited)
}

export async function createTerminal(
  ownerId: number,
  launch: TerminalLaunch,
): Promise<TerminalInfo> {
  const spawn = await loadSpawn()
  // Nothing waits between here and the insert, so two requests cannot both take the last place
  // or the same id.
  if (launch.id !== null && terminals.has(launch.id)) {
    throw new Error('That terminal is already open.')
  }
  makeRoom(ownerId)
  const record = createRecord(ownerId, launch)
  startShell(record, spawn)
  terminals.set(record.id, record)
  notify(ownerId)
  return describe(record)
}

/** Ends the shell if it is running and forgets the terminal. Unknown ids are already gone. */
export function killTerminal(ownerId: number, terminalId: string): void {
  const record = owned(ownerId, terminalId)
  if (record === null) return
  remove(record)
  notify(ownerId)
}

/** Starts an exited terminal's shell again, in the folder it was first started in. */
export async function restartTerminal(ownerId: number, terminalId: string): Promise<TerminalInfo> {
  const spawn = await loadSpawn()
  const record = requireOwned(ownerId, terminalId)
  if (record.pty !== null) throw new Error('That terminal is still running.')
  if (!isDirectory(record.launch.cwd)) throw new Error('That folder no longer exists.')
  startShell(record, spawn)
  // The new shell cannot have printed yet, so the reset is the first thing in its output.
  record.scrollback.clear()
  record.flow.reset()
  keepOutput(record, RESET_SEQUENCE)
  notify(ownerId)
  return describe(record)
}

export function renameTerminal(
  ownerId: number,
  terminalId: string,
  title: string | null,
): TerminalInfo {
  const record = requireOwned(ownerId, terminalId)
  if (record.title !== title) {
    record.title = title
    notify(ownerId)
  }
  return describe(record)
}

/** Starts sending the terminal's output, and returns what it has printed up to this moment. */
export function attachTerminal(ownerId: number, terminalId: string): TerminalSnapshot {
  const record = requireOwned(ownerId, terminalId)
  // Output still waiting belongs to the stream a pane already open is reading; it is sent
  // first so the snapshot below ends exactly where the next batch begins.
  record.batcher.flush()
  record.attached = true
  record.flow.reset()
  return {
    terminal: describe(record),
    data: record.scrollback.read(),
    endOffset: record.scrollback.endOffset,
  }
}

function detach(record: TerminalRecord): void {
  record.attached = false
  record.batcher.dispose()
  // Nothing is drawing, so nothing will confirm what was sent: the shell must not stay paused.
  record.flow.reset()
}

export function detachTerminal(ownerId: number, terminalId: string): void {
  const record = owned(ownerId, terminalId)
  if (record !== null) detach(record)
}

/** A window that reloaded has no panes left, whatever it had attached before. */
export function detachOwner(ownerId: number): void {
  for (const record of terminals.values()) {
    if (record.ownerId === ownerId) detach(record)
  }
}

export function writeTerminal(ownerId: number, terminalId: string, data: string): void {
  const record = owned(ownerId, terminalId)
  if (record === null || record.pty === null) return
  if (data.includes('\r') || data.includes('\n')) record.cwdStale = true
  try {
    record.pty.write(data)
  } catch (cause) {
    console.error('Could not write to a terminal', cause)
  }
}

export function resizeTerminal(
  ownerId: number,
  terminalId: string,
  cols: number,
  rows: number,
): void {
  const record = owned(ownerId, terminalId)
  if (record === null || (record.cols === cols && record.rows === rows)) return
  // Remembered even for an exited terminal, so a restart opens at the pane's size.
  record.cols = cols
  record.rows = rows
  try {
    record.pty?.resize(cols, rows)
  } catch (cause) {
    console.error('Could not resize a terminal', cause)
  }
}

export function ackTerminalData(ownerId: number, terminalId: string, length: number): void {
  owned(ownerId, terminalId)?.flow.acked(length)
}

/** The window is gone: its shells end with it. Nobody is left to tell. */
export function disposeOwner(ownerId: number): void {
  for (const record of [...terminals.values()]) {
    if (record.ownerId === ownerId) remove(record)
  }
}

/** The app is quitting: every shell gets its hangup now, since no timer will outlive the app. */
export function disposeAllTerminals(): void {
  for (const record of terminals.values()) {
    stopProbe(record)
    record.batcher.dispose()
    try {
      record.pty?.kill()
    } catch {
      // Already gone.
    }
    record.pty = null
  }
  terminals.clear()
}
