import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { IpcChannel, type AdamantApi } from '../../../packages/desktop-contract/src/index.ts'
import {
  emitRendererIpcEvent,
  getElectronMockState,
  installElectronMock,
  resetElectronMock,
} from '../../helpers/electron-mock.ts'

installElectronMock()
await import('../../../apps/desktop/src/preload/index.ts')

const api = getElectronMockState().exposedMainWorld.get('adamant') as AdamantApi

describe('desktop preload contextBridge (apps/desktop/src/preload/*)', () => {
  beforeEach(() => {
    const state = getElectronMockState()
    state.rendererInvokeCalls.length = 0
    state.rendererSendCalls.length = 0
  })

  it('exposes window.adamant without leaking ipcRenderer or Node globals', () => {
    assert.ok(api && typeof api === 'object')
    assert.equal('ipcRenderer' in api, false)
    assert.equal('require' in api, false)
    assert.equal(typeof api.getAppInfo, 'function')
    assert.equal(typeof api.subscribeActivity, 'function')
    assert.equal(typeof api.startAgentTasks, 'function')
  })

  it('invokes exact IpcChannels across app, auth, runs, settings, window, and workspaces domains', async () => {
    const state = getElectronMockState()

    await api.getAppInfo()
    await api.getLocalSettings()
    await api.setLocalSetting('adamant:settings', '{"dark":true}')
    await api.checkApiHealth()
    await api.getResourceUsage()
    await api.setPreventSleep(true)
    await api.getHardwareAcceleration()
    await api.setHardwareAcceleration(false)
    await api.getLogTail()
    await api.revealLogFile()
    await api.detectProviders()
    await api.listShells()
    await api.getAppIcon()
    await api.setAppIcon('steel')
    await api.requestMicrophone()
    await api.transcribeVoice(new Uint8Array([1, 2]))

    await api.getAuthStatus()
    await api.startGithubSignIn()
    await api.cancelSignIn()
    await api.signOut()
    await api.getAvatar()

    await api.listRuns()
    await api.getRun('run-1')
    await api.createRun({ repositoryId: 'repo-1', sourceSha: 'abc123' })
    await api.createRun({
      repositoryId: 'repo-1',
      sourceSha: 'abc123',
      modelSettings: { provider: 'codex', model: 'gpt-5' } as unknown as NonNullable<
        Parameters<AdamantApi['createRun']>[0]['modelSettings']
      >,
    })
    await api.stopRun('run-1')
    await api.resumeRun('run-1')
    await api.listRepositories()
    await api.listHealModels()

    await api.getSettings()
    await api.setAutoMerge(true)

    // Field-by-field stripping verification on window & workspaces
    await api.setChromeColors({
      color: '#000',
      symbolColor: '#fff',
      themeSource: 'dark',
      ...({ extraSecret: 'leak' } as object),
    } as Parameters<AdamantApi['setChromeColors']>[0])

    await api.listWorkspaces()
    await api.addWorkspace()
    await api.removeWorkspace('/tmp/repo')
    await api.listWorktrees()
    await api.createWorktree({
      workspacePath: '/tmp/repo',
      branch: 'feat/x',
      baseRef: 'main',
      checkout: 'new',
      carryChanges: false,
    })
    await api.createWorktree({
      workspacePath: '/tmp/repo',
      branch: 'feat/y',
      baseRef: null,
    })
    await api.removeWorktree('/tmp/wt')
    await api.revealPath('/tmp/wt')

    const channels = state.rendererInvokeCalls.map((c) => c.channel)
    assert.ok(channels.includes(IpcChannel.GetAppInfo))
    assert.ok(channels.includes(IpcChannel.AuthStartGithub))
    assert.ok(channels.includes(IpcChannel.RunsCreate))
    assert.ok(channels.includes(IpcChannel.SettingsSetAutoMerge))
    assert.ok(channels.includes(IpcChannel.WorktreesCreate))

    const chromeCall = state.rendererInvokeCalls.find(
      (c) => c.channel === IpcChannel.SetChromeColors,
    )
    assert.deepEqual(chromeCall?.args[0], {
      color: '#000',
      symbolColor: '#fff',
      themeSource: 'dark',
    })
  })

  it('invokes exact IpcChannels across browser, files, github, providers, terminal, tray, notify, and localHost domains', async () => {
    const state = getElectronMockState()

    await api.listBrowserTabs()
    await api.createBrowserTab('https://example.com')
    await api.closeBrowserTab('tab-1')
    await api.navigateBrowserTab('tab-1', 'https://example.com/2')
    await api.commandBrowserTab('tab-1', 'reload')
    await api.setBrowserTabBounds('tab-1', { x: 1, y: 2, width: 300, height: 200 })
    await api.setBrowserTabBounds('tab-1', null)
    await api.captureBrowserTab('tab-1')

    await api.getWorkspaceFolder('/repo')
    await api.getWorkspaceStatus('/repo')
    await api.getWorkspaceDiff({ folder: '/repo', scope: 'unstaged', path: 'a.ts' })
    await api.listWorkspaceDirectory('/repo', '')
    await api.searchWorkspaceFiles('/repo', 'todo')
    await api.readWorkspaceFile('/repo', 'a.ts')
    await api.writeWorkspaceFile({
      folder: '/repo',
      path: 'a.ts',
      text: 'hi',
      expectedRevision: 'rev1',
    })
    await api.watchWorkspaceFolder('/repo')
    api.unwatchWorkspaceFolder('/repo')
    await api.createWorkspaceDirectory('/repo', 'sub')
    await api.moveWorkspacePath('/repo', 'a.ts', 'b.ts')
    await api.trashWorkspacePath('/repo', 'b.ts')
    await api.stageWorkspacePaths('/repo', ['a.ts'])
    await api.unstageWorkspacePaths('/repo', ['a.ts'])
    await api.undoWorkspaceChanges('/repo', ['a.ts'])
    await api.applyWorkspaceHunk({
      folder: '/repo',
      path: 'a.ts',
      scope: 'unstaged',
      hunk: { oldStart: 1, newStart: 1, lines: [{ kind: 'add', text: '+x' }] },
    })
    await api.commitWorkspace('/repo', 'fix')
    await api.listWorkspaceBranches('/repo')
    await api.switchWorkspaceBranch('/repo', 'main', false)
    await api.revealWorkspaceFile('/repo', 'a.ts')
    await api.getWorktreeSweep()

    await api.getRepositoryHealSettings('r1')
    await api.setRepositoryHealSettings('r1', { enabled: true } as unknown as Parameters<
      AdamantApi['setRepositoryHealSettings']
    >[1])
    await api.listRepositoryHealSettings()
    await api.stopAllRepositoryHealing()
    await api.getRepositoryActivity('r1')
    await api.getRepositoryCommit('r1', 'sha1')
    await api.getPullRequest('r1', 5)
    await api.mergePullRequest('r1', 5, 'squash', 'sha1')
    await api.openRepositoryFolder('r1')
    await api.getGithubInstall()
    await api.openGithubInstall()
    await api.getGithubInstallationStatus('org', 'repo')
    await api.listGithubAccountRepos()
    await api.connectGithubAccountRepo('42')
    await api.getRepositoryVulnerabilities('r1')
    await api.fixRepositoryVulnerability('r1', 'f1')
    await api.getRepositoryConflicts('r1')
    await api.resolveRepositoryConflict('r1', { prNumber: 7 } as unknown as Parameters<
      AdamantApi['resolveRepositoryConflict']
    >[1])
    await api.getRepositoryConflictSettings('r1')
    await api.setRepositoryConflictSettings('r1', {
      autoResolve: false,
    } as unknown as Parameters<AdamantApi['setRepositoryConflictSettings']>[1])

    await api.getProviderUsage({})
    await api.listSlashCommands({ folderPath: '/repo', provider: 'claude' })
    await api.listProviderModels('claude', null)
    await api.listProviderProfiles()
    await api.addProviderProfile('codex', 'Work')
    await api.signInProviderProfile('p1')
    await api.submitProviderSignInCode('p1', '123')
    await api.cancelProviderSignIn('p1')
    await api.setProviderApiKey('p1', 'sk-ant-test')
    await api.updateProviderProfile('p1', { label: 'Main' })
    await api.removeProviderProfile('p1')
    await api.selectProviderProfile('codex', 'p1')

    await api.listTerminals()
    await api.createTerminal({
      id: 't1',
      title: 'bash',
      cwd: '/repo',
      shellId: 'bash',
      args: [],
      env: {},
      cols: 80,
      rows: 24,
    })
    await api.killTerminal('t1')
    await api.restartTerminal('t1')
    await api.renameTerminal('t1', 'zsh')
    await api.attachTerminal('t1')
    api.detachTerminal('t1')
    api.writeTerminal('t1', 'ls\n')
    api.resizeTerminal('t1', 100, 30)
    api.ackTerminalData('t1', 128)

    await api.setTrayState({ attention: 0, running: 1, title: 'ok' } as unknown as Parameters<
      AdamantApi['setTrayState']
    >[0])
    await api.showNotification({ id: 'n1', title: 'Hi', body: 'Done' } as unknown as Parameters<
      AdamantApi['showNotification']
    >[0])
    await api.openNotificationSettings()

    await api.chooseRepository()
    await api.listLocalRepositories()
    await api.startLocalWorkflow({ repositoryId: 'r1' } as unknown as Parameters<
      AdamantApi['startLocalWorkflow']
    >[0])
    await api.listLocalWorkflows('r1')
    await api.getLocalWorkflow('w1', 0)
    await api.cancelLocalWorkflow('w1')
    await api.getPerformanceScan('/repo')
    await api.startPerformanceScan('/repo')
    await api.cancelPerformanceScan('/repo')
    await api.getAgentPrompt('/repo', 'm1')
    await api.startAgentPrompt({
      folderPath: '/repo',
      messageId: 'm1',
      prompt: 'hi',
    } as unknown as Parameters<AdamantApi['startAgentPrompt']>[0])
    await api.cancelAgentPrompt('/repo', 'm1')
    await api.respondAgentApproval({ id: 'a1', decision: 'allow' } as unknown as Parameters<
      AdamantApi['respondAgentApproval']
    >[0])
    await api.startAgentTasks({
      folderPath: '/repo',
      messageId: 'm1',
      provider: 'codex',
      model: 'gpt-5',
      effort: 'medium',
      skip: [],
      review: false,
      access: 'supervised',
    })
    await api.getAgentTasks('/repo', 'm1')
    await api.cancelAgentTasks('/repo', 'm1')
    await api.pickAgentAttachments(4)
    await api.addAgentAttachment('note.txt', new Uint8Array([65]))
    await api.removeAgentAttachment('att-1')

    assert.ok(state.rendererSendCalls.some((c) => c.channel === IpcChannel.TerminalWrite))
    assert.ok(state.rendererSendCalls.some((c) => c.channel === IpcChannel.WorkspaceUnwatch))
    assert.ok(state.rendererInvokeCalls.some((c) => c.channel === IpcChannel.AgentAttachmentRemove))
  })

  it('forwards payloads without IpcRendererEvent to listeners and unsubscribes cleanly', () => {
    const state = getElectronMockState()
    const received: unknown[] = []

    const unsubs = [
      api.subscribeActivity((m) => received.push(m)),
      api.onSystemWake(() => received.push('woke')),
      api.onAuthChanged((s) => received.push(s)),
      api.onBrowserTabsChanged((t) => received.push(t)),
      api.onBrowserTabOpened((o) => received.push(o)),
      api.onWorkspaceFilesChanged((f) => received.push(f)),
      api.onAgentApproval((a) => received.push(a)),
      api.onNotificationActivated((n) => received.push(n)),
      api.onProviderProfilesChanged((p) => received.push(p)),
      api.onTerminalData((d) => received.push(d)),
      api.onTerminalsChanged((ts) => received.push(ts)),
      api.onTrayCommand((cmd) => received.push(cmd)),
    ]

    assert.ok(state.rendererSendCalls.some((c) => c.channel === IpcChannel.ActivitySubscribe))
    assert.ok(state.rendererSendCalls.some((c) => c.channel === IpcChannel.NotifyReady))
    assert.ok(state.rendererSendCalls.some((c) => c.channel === IpcChannel.TrayReady))

    emitRendererIpcEvent(IpcChannel.ActivityEvent, { kind: 'connected' })
    emitRendererIpcEvent(IpcChannel.SystemWake)
    emitRendererIpcEvent(IpcChannel.AuthChanged, { signedIn: true })
    emitRendererIpcEvent(IpcChannel.BrowserTabsChanged, [])
    emitRendererIpcEvent(IpcChannel.BrowserTabOpened, { id: 't1' })
    emitRendererIpcEvent(IpcChannel.WorkspaceFilesChanged, { folder: '/a' })
    emitRendererIpcEvent(IpcChannel.AgentApprovalRequest, { id: 'req-1' })
    emitRendererIpcEvent(IpcChannel.NotifyActivated, { id: 'n1' })
    emitRendererIpcEvent(IpcChannel.ProviderProfilesChanged, { profiles: [] })
    emitRendererIpcEvent(IpcChannel.TerminalData, { terminalId: 't1', data: 'ok' })
    emitRendererIpcEvent(IpcChannel.TerminalsChanged, [])
    emitRendererIpcEvent(IpcChannel.TrayCommand, { action: 'quit' })

    assert.equal(received.length, 12)
    assert.deepEqual(received[0], { kind: 'connected' })
    assert.equal(received[1], 'woke')

    for (const unsub of unsubs) unsub()
    assert.ok(state.rendererSendCalls.some((c) => c.channel === IpcChannel.ActivityUnsubscribe))

    // Subsequent events must not deliver to unsubscribed listeners
    const before = received.length
    emitRendererIpcEvent(IpcChannel.ActivityEvent, { kind: 'disconnected' })
    emitRendererIpcEvent(IpcChannel.SystemWake)
    assert.equal(received.length, before)

    // Keep reset helper exercised
    resetElectronMock()
  })
})
