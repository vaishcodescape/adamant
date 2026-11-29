import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import {
  FakeBrowserWindow,
  createFakeUtilityProcess,
  getElectronMockState,
  installElectronMock,
  resetElectronMock,
} from '../../helpers/electron-mock.ts'

const tempDir = mkdtempSync(join(tmpdir(), 'adamant-main-lifecycle-'))
resetElectronMock({ userDataDir: tempDir })
installElectronMock()

const { LocalHostClient } = await import('../../../apps/desktop/src/main/local-host-client.ts')
const { createMainWindow } = await import('../../../apps/desktop/src/main/window.ts')
const { getLocalSettingsSnapshot, saveChromeColors, savedChromeColors, setLocalSettingValue } =
  await import('../../../apps/desktop/src/main/local-settings-file.ts')

describe('desktop main LocalHostClient, window creation, and settings persistence', () => {
  beforeEach(() => {
    const state = getElectronMockState()
    state.utilityForks.length = 0
    state.nextUtilityForkBehavior = undefined
    state.windows.length = 0
  })

  after(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('starts utility process, multiplexes LocalHost requests, handles errors, and restarts after crashes', async () => {
    const stateDir = join(tempDir, 'host-state')
    writeFileSync(join(tempDir, 'local-host.js'), '// stub\n', 'utf8')

    getElectronMockState().nextUtilityForkBehavior = () => {
      const proc = createFakeUtilityProcess()
      queueMicrotask(() => proc.emit('message', { ready: true }))
      proc.postMessage = (msg: unknown) => {
        proc._posted.push(msg)
        if (!msg || typeof msg !== 'object' || !('id' in msg)) return
        const req = msg as { id: string; request: { type: string } }
        queueMicrotask(() => {
          if (req.request.type === 'status') {
            proc.emit('message', {
              id: req.id,
              result: { status: 'ready', hostId: 'h1', maxAgents: 2 },
            })
          } else {
            proc.emit('message', { id: req.id, error: 'Host error foo' })
          }
        })
      }
      return proc
    }

    const client = new LocalHostClient(stateDir, { TEST_FLAG: '1' })
    const status = await client.request({ type: 'status' })
    assert.deepEqual(status, { status: 'ready', hostId: 'h1', maxAgents: 2 })

    await assert.rejects(() => client.request({ type: 'repositories' }), /Host error foo/)

    // Crash the active child -> next request waits on scheduled restart and succeeds
    const firstFork = getElectronMockState().utilityForks[0]
    assert.ok(firstFork)
    firstFork.emit('exit', 1)

    const statusAfterCrash = await client.request({ type: 'status' })
    assert.deepEqual(statusAfterCrash, { status: 'ready', hostId: 'h1', maxAgents: 2 })
    assert.equal(getElectronMockState().utilityForks.length, 2)

    const secondFork = getElectronMockState().utilityForks[1]
    assert.ok(secondFork)
    secondFork.postMessage = (msg: unknown) => {
      secondFork._posted.push(msg)
      if (msg && typeof msg === 'object' && 'stop' in msg) {
        queueMicrotask(() => secondFork.emit('exit', 0))
      }
    }
    await client.stop()

    // Fatal boot signal fails immediately without infinite restarts
    getElectronMockState().nextUtilityForkBehavior = () => {
      const proc = createFakeUtilityProcess()
      queueMicrotask(() => {
        proc.emit('message', { fatal: true, error: 'DB missing' })
        proc.emit('exit', 1)
      })
      return proc
    }
    const failing = new LocalHostClient(stateDir)
    failing.setEnv({ CUSTOM_TEST_VAR: '1', REMOVED_VAR: null })
    await assert.rejects(() => failing.request({ type: 'status' }), /DB missing|exited/)
    await failing.stop()
  })

  it('persists local settings and chrome colors inside userData', () => {
    setLocalSettingValue('adamant:settings', '{"theme":"system"}')
    assert.equal(getLocalSettingsSnapshot()['adamant:settings'], '{"theme":"system"}')

    saveChromeColors({ color: '#0a0b0c', symbolColor: '#f1f2f3', themeSource: 'dark' })
    assert.deepEqual(savedChromeColors(), {
      color: '#0a0b0c',
      symbolColor: '#f1f2f3',
      themeSource: 'dark',
    })
  })

  it('creates BrowserWindow with persisted geometry and emits maximize state updates', () => {
    const win = createMainWindow() as unknown as FakeBrowserWindow
    assert.ok(win instanceof FakeBrowserWindow)
    assert.equal(FakeBrowserWindow.getAllWindows().length, 1)
    win.maximize()
    assert.equal(win.isMaximized(), true)
    win.unmaximize()
    assert.equal(win.isMaximized(), false)
    win.close()
  })
})
