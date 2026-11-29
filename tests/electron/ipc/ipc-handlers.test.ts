import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { IpcChannel } from '../../../packages/desktop-contract/src/index.ts'
import { PublicError } from '../../../packages/contract/src/errors.ts'
import {
  FakeBrowserWindow,
  createFakeWebContents,
  getElectronMockState,
  installElectronMock,
  invokeMainHandler,
  resetElectronMock,
} from '../../helpers/electron-mock.ts'

const tempDir = mkdtempSync(join(tmpdir(), 'adamant-ipc-test-'))
resetElectronMock({ userDataDir: tempDir })
installElectronMock()

const { handle } = await import('../../../apps/desktop/src/main/ipc/handle.ts')
const { registerIpcHandlers } = await import('../../../apps/desktop/src/main/ipc/index.ts')

describe('desktop main IPC handle wrapper and all 16 domain handlers', () => {
  const hostRequests: Array<{ method: string; payload: unknown }> = []

  beforeEach(() => {
    hostRequests.length = 0
    registerIpcHandlers({
      request: async (raw) => {
        const req = raw as { method: string }
        hostRequests.push({ method: req.method, payload: req })
        if (req.method === 'repositories') return []
        if (req.method === 'workflows') return []
        return { ok: true, method: req.method }
      },
    })
  })

  after(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('registers handlers across all desktop IPC domains', () => {
    const { ipcHandlers, ipcOnListeners } = getElectronMockState()
    const required = [
      IpcChannel.GetAppInfo,
      IpcChannel.GetLocalSettings,
      IpcChannel.SetLocalSettings,
      IpcChannel.AuthStatus,
      IpcChannel.RunsList,
      IpcChannel.SettingsGet,
      IpcChannel.SettingsSetAutoMerge,
      IpcChannel.SetChromeColors,
      IpcChannel.ProvidersUsage,
      IpcChannel.WorkspacesList,
      IpcChannel.TraySetState,
      IpcChannel.TerminalsList,
      IpcChannel.BrowserTabsList,
      IpcChannel.WorkspaceFolderGet,
      IpcChannel.RepositoryHealSettingsList,
      IpcChannel.NotifyShow,
      IpcChannel.ListLocalRepositories,
      IpcChannel.AgentApprovalRespond,
    ]
    for (const ch of required) {
      assert.ok(ipcHandlers.has(ch), `Missing ipcMain.handle registration for ${ch}`)
    }
    assert.ok(ipcOnListeners.has(IpcChannel.ActivitySubscribe))
    assert.ok(ipcOnListeners.has(IpcChannel.TrayReady))
    assert.ok(ipcOnListeners.has(IpcChannel.NotifyReady))
  })

  it('scrubs internal errors via handle() while preserving scrubbed PublicError messages', async () => {
    const win = new FakeBrowserWindow()
    handle('test:internal-error', () => {
      throw new Error('PG password postgres://admin:secret@db.internal:5432/adamant leaked')
    })
    handle('test:empty-error', () => {
      throw new Error('')
    })
    handle('test:public-error', () => {
      throw new PublicError('invalid', 'Cannot reach https://internal.corp:8443/api for project')
    })

    await assert.rejects(
      () => invokeMainHandler('test:internal-error', win.webContents),
      (err: Error) => {
        assert.doesNotMatch(err.message, /secret|db\.internal/)
        assert.match(err.message, /a service/)
        return true
      },
    )
    await assert.rejects(
      () => invokeMainHandler('test:empty-error', win.webContents),
      (err: Error) => {
        assert.equal(err.message, 'Something went wrong. Try again.')
        return true
      },
    )
    await assert.rejects(
      () => invokeMainHandler('test:public-error', win.webContents),
      (err: Error) => {
        assert.equal(err.message, 'Cannot reach https://internal.corp:8443/api for project')
        return true
      },
    )
  })

  it('handles app info, local settings persistence, hardware acceleration, icons, notifications, and tray', async () => {
    const win = new FakeBrowserWindow()

    const info = await invokeMainHandler<{ name: string; version: string }>(
      IpcChannel.GetAppInfo,
      win.webContents,
    )
    assert.equal(info.name, 'Adamant')
    assert.equal(info.version, '0.1.0-test')

    await invokeMainHandler(
      IpcChannel.SetLocalSettings,
      win.webContents,
      'adamant:settings',
      '{"mode":"dark"}',
    )
    const settings = await invokeMainHandler<Record<string, string>>(
      IpcChannel.GetLocalSettings,
      win.webContents,
    )
    assert.equal(settings['adamant:settings'], '{"mode":"dark"}')

    const usage = await invokeMainHandler<{ processCount: number }>(
      IpcChannel.GetResourceUsage,
      win.webContents,
    )
    assert.ok(usage.processCount >= 1)

    await invokeMainHandler(IpcChannel.SetPreventSleep, win.webContents, true)
    await invokeMainHandler(IpcChannel.SetPreventSleep, win.webContents, false)

    const accel = await invokeMainHandler(IpcChannel.GetHardwareAcceleration, win.webContents)
    assert.equal(typeof accel, 'object')

    const currentIcon = await invokeMainHandler<string>(IpcChannel.AppIconGet, win.webContents)
    await invokeMainHandler(IpcChannel.AppIconSet, win.webContents, currentIcon)
    assert.equal(await invokeMainHandler(IpcChannel.AppIconGet, win.webContents), currentIcon)
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.AppIconSet, win.webContents, 'invalid-icon-xyz'),
    )

    const shown = await invokeMainHandler<boolean>(IpcChannel.NotifyShow, win.webContents, {
      title: 'Heal Ready',
      body: 'Candidate validated',
      runId: '11111111-1111-4111-8111-111111111111',
    })
    assert.equal(shown, true)
    assert.equal(getElectronMockState().notificationsShown[0]?.title, 'Heal Ready')

    await invokeMainHandler(IpcChannel.TraySetState, win.webContents, {
      attention: 1,
      running: 0,
      title: '1 ready',
    })

    await invokeMainHandler(IpcChannel.SetChromeColors, win.webContents, {
      color: '#111111',
      symbolColor: '#ffffff',
      themeSource: 'dark',
    })
  })

  it('rejects malformed or path-escaping arguments across IPC boundaries', async () => {
    const win = new FakeBrowserWindow()
    const detachedWebContents = createFakeWebContents(777)

    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.SetLocalSettings, win.webContents, '__proto__', 'bad'),
    )
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.SetPreventSleep, win.webContents, 'yes'),
    )
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.SetHardwareAcceleration, win.webContents, 123),
    )
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.SettingsSetAutoMerge, win.webContents, 'true'),
    )
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.WorkspacesRemove, win.webContents, 'relative/path'),
    )
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.WorktreesCreate, win.webContents, {
        workspacePath: '/abs/path',
        branch: '',
        baseRef: null,
      }),
    )
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.WorkspaceFolderGet, win.webContents, 'relative\0bad'),
    )
    await assert.rejects(() =>
      invokeMainHandler(IpcChannel.WorkspaceFileWrite, win.webContents, {
        folder: 'relative',
        path: 'a.ts',
        text: 'x',
        expectedRevision: null,
      }),
    )
    await assert.rejects(
      () => invokeMainHandler(IpcChannel.BrowserTabsList, detachedWebContents),
      /Browser tabs are not available here/,
    )
    await assert.rejects(
      () => invokeMainHandler(IpcChannel.BrowserTabClose, win.webContents, 'not-a-uuid'),
      /Invalid browser tab/,
    )
    await assert.rejects(
      () => invokeMainHandler(IpcChannel.BrowserTabCreate, win.webContents, 'x'.repeat(5000)),
      /Enter a web address/,
    )
  })

  it('forwards local-host IPC requests to the injected LocalHostClient mock', async () => {
    const win = new FakeBrowserWindow()
    const repoId = '11111111-1111-4111-8111-111111111111'
    const runId = '22222222-2222-4222-8222-222222222222'
    const repos = await invokeMainHandler(IpcChannel.ListLocalRepositories, win.webContents)
    assert.deepEqual(repos, [])
    const workflows = await invokeMainHandler(
      IpcChannel.ListLocalWorkflows,
      win.webContents,
      repoId,
    )
    assert.deepEqual(workflows, [])
    await invokeMainHandler(IpcChannel.CancelLocalWorkflow, win.webContents, runId)
    assert.deepEqual(
      hostRequests.map((r) => r.method),
      ['repositories', 'workflows', 'cancel'],
    )
    assert.ok(typeof EventEmitter === 'function')
  })
})
