import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

type IpcHandler = (event: FakeIpcEvent, ...args: unknown[]) => unknown
type Listener = (...args: unknown[]) => void

export interface FakeWebContents {
  id: number
  isDestroyed: () => boolean
  send: (channel: string, ...args: unknown[]) => void
  on: (event: string, fn: Listener) => void
  once: (event: string, fn: Listener) => void
  removeListener: (event: string, fn: Listener) => void
  getURL: () => string
  openDevTools: () => void
  setWindowOpenHandler: (fn: unknown) => void
  session: FakeSession
  _sent: Array<{ channel: string; args: unknown[] }>
  _emit: (event: string, ...args: unknown[]) => void
  _destroyed: boolean
}

export interface FakeSession {
  setPermissionRequestHandler: (fn: unknown) => void
  setPermissionCheckHandler: (fn: unknown) => void
  clearStorageData: () => Promise<void>
}

export interface FakeIpcEvent {
  sender: FakeWebContents
}

export interface FakeChildUtilityProcess {
  pid: number
  postMessage: (msg: unknown) => void
  kill: () => boolean
  on: (event: string, fn: Listener) => FakeChildUtilityProcess
  once: (event: string, fn: Listener) => FakeChildUtilityProcess
  off: (event: string, fn: Listener) => FakeChildUtilityProcess
  emit: (event: string, ...args: unknown[]) => void
  stdout: { setEncoding: () => void; on: () => void } | null
  stderr: { setEncoding: () => void; on: () => void } | null
  _posted: unknown[]
  _killed: boolean
}

export interface ElectronMockState {
  userDataDir: string
  isPackaged: boolean
  ipcHandlers: Map<string, IpcHandler>
  ipcOnListeners: Map<string, Set<Listener>>
  rendererInvokeCalls: Array<{ channel: string; args: unknown[] }>
  rendererSendCalls: Array<{ channel: string; args: unknown[] }>
  rendererInvokeMock: (channel: string, ...args: unknown[]) => Promise<unknown>
  rendererListeners: Map<string, Set<Listener>>
  exposedMainWorld: Map<string, unknown>
  openedExternalUrls: string[]
  shownInFolder: string[]
  safeStorageAvailable: boolean
  notificationsShown: Array<{ title: string; body?: string }>
  utilityForks: FakeChildUtilityProcess[]
  nextUtilityForkBehavior?: (() => FakeChildUtilityProcess) | undefined
  windows: FakeBrowserWindow[]
  trays: FakeTray[]
  dialogs: {
    openResult: { canceled: boolean; filePaths: string[] }
    saveResult: { canceled: boolean; filePath?: string }
  }
}

function createFakeSession(): FakeSession {
  return {
    setPermissionRequestHandler: () => {},
    setPermissionCheckHandler: () => {},
    clearStorageData: async () => {},
  }
}

export function createFakeWebContents(id = 1): FakeWebContents {
  const listeners = new Map<string, Set<Listener>>()
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const wc: FakeWebContents = {
    id,
    _destroyed: false,
    _sent: sent,
    isDestroyed: () => wc._destroyed,
    send: (channel, ...args) => {
      sent.push({ channel, args })
    },
    on: (event, fn) => {
      const set = listeners.get(event) ?? new Set<Listener>()
      set.add(fn)
      listeners.set(event, set)
    },
    once: (event, fn) => {
      const wrapper: Listener = (...args) => {
        wc.removeListener(event, wrapper)
        fn(...args)
      }
      wc.on(event, wrapper)
    },
    removeListener: (event, fn) => {
      listeners.get(event)?.delete(fn)
    },
    getURL: () => 'https://127.0.0.1:5273/',
    openDevTools: () => {},
    setWindowOpenHandler: () => {},
    session: createFakeSession(),
    _emit: (event, ...args) => {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args)
    },
  }
  return wc
}

export class FakeBrowserWindow {
  private static nextId = 1
  readonly id: number
  readonly webContents: FakeWebContents
  private listeners = new Map<string, Set<Listener>>()
  private bounds = { x: 100, y: 100, width: 1280, height: 800 }
  private maximized = false
  private minimized = false
  private destroyed = false
  private contentViews: unknown[] = []
  title = 'Adamant'

  constructor(_options?: unknown) {
    this.id = FakeBrowserWindow.nextId++
    this.webContents = createFakeWebContents(this.id)
    getElectronMockState().windows.push(this)
  }

  static getAllWindows(): FakeBrowserWindow[] {
    return getElectronMockState().windows.filter((w) => !w.isDestroyed())
  }

  static getFocusedWindow(): FakeBrowserWindow | null {
    return FakeBrowserWindow.getAllWindows()[0] ?? null
  }

  static fromWebContents(wc: FakeWebContents): FakeBrowserWindow | null {
    return FakeBrowserWindow.getAllWindows().find((w) => w.webContents === wc) ?? null
  }

  on(event: string, fn: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(fn)
    this.listeners.set(event, set)
    return this
  }

  once(event: string, fn: Listener): this {
    const wrapper: Listener = (...args) => {
      this.removeListener(event, wrapper)
      fn(...args)
    }
    return this.on(event, wrapper)
  }

  removeListener(event: string, fn: Listener): this {
    this.listeners.get(event)?.delete(fn)
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    for (const fn of [...(this.listeners.get(event) ?? [])]) fn(...args)
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.destroyed = true
    this.webContents._destroyed = true
    this.emit('closed')
  }

  close(): void {
    this.emit('close')
    this.destroy()
  }

  isVisible(): boolean {
    return true
  }
  setTitleBarOverlay(_options: unknown): void {}
  setMenuBarVisibility(_visible: boolean): void {}
  setAutoHideMenuBar(_hide: boolean): void {}

  show(): void {}
  hide(): void {}
  focus(): void {}
  minimize(): void {
    this.minimized = true
  }
  isMinimized(): boolean {
    return this.minimized
  }
  restore(): void {
    this.minimized = false
  }
  maximize(): void {
    this.maximized = true
    this.emit('maximize')
  }
  unmaximize(): void {
    this.maximized = false
    this.emit('unmaximize')
  }
  isMaximized(): boolean {
    return this.maximized
  }
  getBounds() {
    return { ...this.bounds }
  }
  getNormalBounds() {
    return { ...this.bounds }
  }
  setBounds(next: Partial<{ x: number; y: number; width: number; height: number }>): void {
    this.bounds = { ...this.bounds, ...next }
  }
  loadURL(_url: string): Promise<void> {
    return Promise.resolve()
  }
  loadFile(_file: string): Promise<void> {
    return Promise.resolve()
  }
  setTitle(title: string): void {
    this.title = title
  }
  setIcon(_icon: unknown): void {}
  setBackgroundColor(_color: string): void {}
  contentView = {
    addChildView: (view: unknown) => {
      this.contentViews.push(view)
    },
    removeChildView: (view: unknown) => {
      this.contentViews = this.contentViews.filter((v) => v !== view)
    },
  }
}

export class FakeTray {
  tooltip = ''
  contextMenu: unknown = null
  private listeners = new Map<string, Set<Listener>>()
  destroyed = false
  constructor(_icon: unknown) {
    getElectronMockState().trays.push(this)
  }
  setToolTip(tip: string): void {
    this.tooltip = tip
  }
  setImage(_icon: unknown): void {}
  setContextMenu(menu: unknown): void {
    this.contextMenu = menu
  }
  on(event: string, fn: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(fn)
    this.listeners.set(event, set)
    return this
  }
  popUpContextMenu(): void {}
  destroy(): void {
    this.destroyed = true
  }
}

export function createFakeUtilityProcess(): FakeChildUtilityProcess {
  const listeners = new Map<string, Set<Listener>>()
  const posted: unknown[] = []
  const proc: FakeChildUtilityProcess = {
    pid: 42_001,
    _posted: posted,
    _killed: false,
    stdout: null,
    stderr: null,
    postMessage: (msg) => {
      posted.push(msg)
    },
    kill: () => {
      proc._killed = true
      return true
    },
    on: (event, fn) => {
      const set = listeners.get(event) ?? new Set<Listener>()
      set.add(fn)
      listeners.set(event, set)
      return proc
    },
    once: (event, fn) => {
      const wrap: Listener = (...args) => {
        proc.off(event, wrap)
        fn(...args)
      }
      return proc.on(event, wrap)
    },
    off: (event, fn) => {
      listeners.get(event)?.delete(fn)
      return proc
    },
    emit: (event, ...args) => {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args)
    },
  }
  return proc
}

const DEFAULT_USER_DATA = mkdtempSync(join(tmpdir(), 'adamant-electron-mock-'))

function makeInitialState(): ElectronMockState {
  mkdirSync(DEFAULT_USER_DATA, { recursive: true })
  return {
    userDataDir: DEFAULT_USER_DATA,
    isPackaged: false,
    ipcHandlers: new Map(),
    ipcOnListeners: new Map(),
    rendererInvokeCalls: [],
    rendererSendCalls: [],
    rendererInvokeMock: async () => undefined,
    rendererListeners: new Map(),
    exposedMainWorld: new Map(),
    openedExternalUrls: [],
    shownInFolder: [],
    safeStorageAvailable: true,
    notificationsShown: [],
    utilityForks: [],
    windows: [],
    trays: [],
    dialogs: {
      openResult: { canceled: true, filePaths: [] },
      saveResult: { canceled: true },
    },
  }
}

const GLOBAL_STATE_KEY = '__adamantElectronMockState'
const GLOBAL_HOOK_KEY = '__adamantElectronHooksRegistered'

export function getElectronMockState(): ElectronMockState {
  const g = globalThis as Record<string, unknown>
  if (!g[GLOBAL_STATE_KEY]) {
    g[GLOBAL_STATE_KEY] = makeInitialState()
  }
  return g[GLOBAL_STATE_KEY] as ElectronMockState
}

export function resetElectronMock(overrides?: { userDataDir?: string }): ElectronMockState {
  const fresh = makeInitialState()
  if (overrides?.userDataDir) {
    mkdirSync(overrides.userDataDir, { recursive: true })
    fresh.userDataDir = overrides.userDataDir
  }
  ;(globalThis as Record<string, unknown>)[GLOBAL_STATE_KEY] = fresh
  return fresh
}

export function buildElectronExports() {
  const state = () => getElectronMockState()
  const blockerIds = new Set<number>()
  let nextBlocker = 1

  const appListeners = new Map<string, Set<Listener>>()

  return {
    app: {
      getName: () => 'Adamant',
      getVersion: () => '0.1.0-test',
      get isPackaged() {
        return state().isPackaged
      },
      getAppPath: () => resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/desktop'),
      getPath: (name: string) => {
        if (name === 'userData' || name === 'logs' || name === 'appData') return state().userDataDir
        return state().userDataDir
      },
      setPath: () => {},
      getAppMetrics: () => [
        {
          pid: 1,
          type: 'Browser',
          cpu: { percentCPUUsage: 1.5 },
          memory: { workingSetSize: 1024 },
        },
      ],
      whenReady: () => Promise.resolve(),
      quit: () => {},
      requestSingleInstanceLock: () => true,
      disableHardwareAcceleration: () => {},
      isHardwareAccelerationEnabled: () => true,
      setAppUserModelId: () => {},
      on: (ev: string, fn: Listener) => {
        const set = appListeners.get(ev) ?? new Set<Listener>()
        set.add(fn)
        appListeners.set(ev, set)
      },
      once: (ev: string, fn: Listener) => {
        const wrap: Listener = (...args) => {
          appListeners.get(ev)?.delete(wrap)
          fn(...args)
        }
        const set = appListeners.get(ev) ?? new Set<Listener>()
        set.add(wrap)
        appListeners.set(ev, set)
      },
    },
    BrowserWindow: FakeBrowserWindow,
    Tray: FakeTray,
    Menu: {
      buildFromTemplate: (items: unknown[]) => ({ items }),
      setApplicationMenu: () => {},
    },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => false, resize: () => ({ isEmpty: () => false }) }),
      createEmpty: () => ({ isEmpty: () => true, resize: () => ({ isEmpty: () => true }) }),
      createFromDataURL: () => ({ isEmpty: () => false }),
    },
    nativeTheme: {
      shouldUseDarkColors: false,
      themeSource: 'system',
      on: () => {},
      removeListener: () => {},
    },
    ipcMain: {
      handle: (channel: string, fn: IpcHandler) => {
        state().ipcHandlers.set(channel, fn)
      },
      removeHandler: (channel: string) => {
        state().ipcHandlers.delete(channel)
      },
      on: (channel: string, fn: Listener) => {
        const set = state().ipcOnListeners.get(channel) ?? new Set<Listener>()
        set.add(fn)
        state().ipcOnListeners.set(channel, set)
      },
      removeListener: (channel: string, fn: Listener) => {
        state().ipcOnListeners.get(channel)?.delete(fn)
      },
    },
    ipcRenderer: {
      invoke: (channel: string, ...args: unknown[]) => {
        state().rendererInvokeCalls.push({ channel, args })
        return state().rendererInvokeMock(channel, ...args)
      },
      send: (channel: string, ...args: unknown[]) => {
        state().rendererSendCalls.push({ channel, args })
      },
      on: (channel: string, fn: Listener) => {
        const set = state().rendererListeners.get(channel) ?? new Set<Listener>()
        set.add(fn)
        state().rendererListeners.set(channel, set)
      },
      removeListener: (channel: string, fn: Listener) => {
        state().rendererListeners.get(channel)?.delete(fn)
      },
      off: (channel: string, fn: Listener) => {
        state().rendererListeners.get(channel)?.delete(fn)
      },
    },
    contextBridge: {
      exposeInMainWorld: (key: string, api: unknown) => {
        state().exposedMainWorld.set(key, api)
      },
    },
    dialog: {
      showOpenDialog: async () => state().dialogs.openResult,
      showSaveDialog: async () => state().dialogs.saveResult,
    },
    shell: {
      openExternal: async (url: string) => {
        state().openedExternalUrls.push(url)
      },
      showItemInFolder: (filePath: string) => {
        state().shownInFolder.push(filePath)
      },
      trashItem: async () => {},
    },
    safeStorage: {
      isEncryptionAvailable: () => state().safeStorageAvailable,
      encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
      decryptString: (buf: Buffer) => {
        const str = buf.toString('utf8')
        if (!str.startsWith('enc:')) throw new Error('Invalid encrypted payload')
        return str.slice(4)
      },
    },
    session: {
      defaultSession: createFakeSession(),
      fromPartition: () => createFakeSession(),
    },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
    },
    powerMonitor: {
      on: () => {},
      removeListener: () => {},
      getSystemIdleTime: () => 0,
    },
    powerSaveBlocker: {
      start: () => {
        const id = nextBlocker++
        blockerIds.add(id)
        return id
      },
      stop: (id: number) => {
        blockerIds.delete(id)
      },
      isStarted: (id: number) => blockerIds.has(id),
    },
    systemPreferences: {
      getMediaAccessStatus: () => 'granted',
      askForMediaAccess: async () => true,
    },
    Notification: class FakeNotification {
      static isSupported() {
        return true
      }
      constructor(opts: { title: string; body?: string }) {
        state().notificationsShown.push(opts)
      }
      show() {}
      on() {
        return this
      }
    },
    WebContentsView: class FakeWebContentsView {
      webContents = createFakeWebContents(99)
      setBounds() {}
    },
    utilityProcess: {
      fork: () => {
        const custom = state().nextUtilityForkBehavior
        const proc = custom ? custom() : createFakeUtilityProcess()
        state().utilityForks.push(proc)
        return proc
      },
    },
  }
}

export async function invokeMainHandler<T = unknown>(
  channel: string,
  sender: FakeWebContents = new FakeBrowserWindow().webContents,
  ...args: unknown[]
): Promise<T> {
  const handler = getElectronMockState().ipcHandlers.get(channel)
  if (!handler) throw new Error(`No IPC handler registered for ${channel}`)
  return (await handler({ sender }, ...args)) as T
}

export function emitRendererIpcEvent(channel: string, ...args: unknown[]): void {
  const listeners = getElectronMockState().rendererListeners.get(channel)
  if (!listeners) return
  for (const fn of [...listeners]) {
    fn({}, ...args)
  }
}

const DESKTOP_CONTRACT_ENTRY = pathToFileURL(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../packages/desktop-contract/src/index.ts'),
).href

const CONTRACT_ENTRY = pathToFileURL(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../packages/contract/src/index.ts'),
).href

export function installElectronMock(): void {
  const g = globalThis as Record<string, unknown>
  g.__adamantElectronExports = buildElectronExports()
  if (g[GLOBAL_HOOK_KEY]) return
  g[GLOBAL_HOOK_KEY] = true

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'electron') {
        return { url: 'mock:electron', shortCircuit: true, format: 'module' }
      }
      if (specifier === '@adamant/desktop-contract') {
        return { url: DESKTOP_CONTRACT_ENTRY, shortCircuit: true, format: 'module-typescript' }
      }
      if (specifier === '@adamant/contract') {
        return { url: CONTRACT_ENTRY, shortCircuit: true, format: 'module-typescript' }
      }
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        context.parentURL?.startsWith('file://') &&
        context.parentURL.includes('/apps/desktop/src/')
      ) {
        const parentDir = dirname(fileURLToPath(context.parentURL))
        const candidates = specifier.endsWith('.mjs')
          ? [resolve(parentDir, specifier), resolve(parentDir, `${specifier.slice(0, -4)}.mts`)]
          : specifier.endsWith('.js')
            ? [resolve(parentDir, specifier), resolve(parentDir, `${specifier.slice(0, -3)}.ts`)]
            : !/\.(?:ts|mts|mjs|js|json)$/.test(specifier)
              ? [
                  resolve(parentDir, `${specifier}.ts`),
                  resolve(parentDir, `${specifier}.mts`),
                  resolve(parentDir, `${specifier}.mjs`),
                  resolve(parentDir, specifier, 'index.ts'),
                ]
              : []
        for (const candidate of candidates) {
          if (existsSync(candidate)) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true }
          }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:electron') {
        const exportsObj = buildElectronExports()
        const names = Object.keys(exportsObj)
        const lines = [
          'const e = globalThis.__adamantElectronExports;',
          ...names.map((n) => `export const ${n} = e.${n};`),
          'export default e;',
        ]
        return {
          format: 'module',
          shortCircuit: true,
          source: lines.join('\n'),
        }
      }
      const res = nextLoad(url, context)
      if (
        url.includes('/apps/desktop/src/main/') &&
        (res.format === 'module' || res.format === 'module-typescript') &&
        res.source !== undefined
      ) {
        const text =
          typeof res.source === 'string'
            ? res.source
            : Buffer.from(
                res.source instanceof ArrayBuffer
                  ? new Uint8Array(res.source)
                  : (res.source as Uint8Array),
              ).toString('utf8')
        if (text.includes('__dirname') || text.includes('__filename')) {
          const prefix =
            "import { dirname as __adamantDir } from 'node:path'; import { fileURLToPath as __adamantFile } from 'node:url'; const __filename: string = __adamantFile(import.meta.url); const __dirname: string = __adamantDir(__filename); "
          return { ...res, source: prefix + text }
        }
      }
      return res
    },
  })
}
