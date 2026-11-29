import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AgentTurnSettings,
  sessionSettingsForMode,
} from '../../packages/contract/src/workspace-sessions.ts'
import {
  pathInsideFolder,
  workspaceEditDecision,
} from '../../server/orchestrator/workspace-edit-policy.ts'

const folder = '/work/app'

describe('workspace edit policy', () => {
  it('rejects a writable plan turn and keeps agent turns writable', () => {
    const writable = {
      cwd: folder,
      sandbox: 'workspace-write' as const,
      approvals: 'ask' as const,
    }
    assert.equal(AgentTurnSettings.safeParse({ mode: 'plan', session: writable }).success, false)
    assert.equal(
      AgentTurnSettings.safeParse({
        mode: 'plan',
        session: sessionSettingsForMode('plan', writable),
      }).success,
      true,
    )
    assert.equal(sessionSettingsForMode('plan', writable).sandbox, 'read-only')
    assert.equal(sessionSettingsForMode('agent', writable).sandbox, 'workspace-write')
  })

  it('asks before a supervised edit, allows one inside the folder, and declines shell and publication', () => {
    assert.equal(pathInsideFolder(folder, 'src/app.ts'), true)
    assert.equal(pathInsideFolder(folder, '../secret'), false)
    assert.equal(
      workspaceEditDecision({
        access: 'supervised',
        kind: 'file-change',
        folder,
        cwd: folder,
        paths: ['src/app.ts'],
      }),
      'ask',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'auto_accept_edits',
        kind: 'file-change',
        folder,
        cwd: folder,
        paths: ['src/app.ts'],
      }),
      'allow',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'auto_accept_edits',
        kind: 'command',
        folder,
        cwd: folder,
        command: 'npm test',
        paths: [],
      }),
      'deny',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'command',
        folder,
        cwd: folder,
        command: 'git push origin main',
        paths: [],
      }),
      'deny',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'command',
        folder,
        cwd: folder,
        command: 'npm test',
        paths: [],
      }),
      'allow',
    )
    assert.equal(
      workspaceEditDecision({
        access: 'full_access',
        kind: 'file-change',
        folder,
        cwd: folder,
        paths: ['/elsewhere/file.ts'],
      }),
      'deny',
    )
  })
})
