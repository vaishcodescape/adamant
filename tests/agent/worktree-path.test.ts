import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { relativeInsideRoot } from '../../server/shared/worktree-path.ts'

describe('worktree path containment', () => {
  it('treats a Windows realpath with a different spelling as inside the worktree', () => {
    const root = 'C:\\Repo'
    assert.equal(relativeInsideRoot(root, 'c:\\repo\\src\\app.ts', 'win32'), 'src\\app.ts')
    assert.equal(relativeInsideRoot(`${root}\\`, 'C:/Repo/src/app.ts', 'win32'), 'src\\app.ts')
    assert.equal(relativeInsideRoot(root, 'c:\\repo\\.git\\config', 'win32'), '.git\\config')
    assert.equal(relativeInsideRoot(root, 'C:\\Repo-other\\src\\app.ts', 'win32'), null)
    assert.equal(relativeInsideRoot(root, 'D:\\Repo\\src\\app.ts', 'win32'), null)
    assert.equal(relativeInsideRoot(root, 'C:\\Repo\\..\\..\\Windows\\win.ini', 'win32'), null)
    assert.equal(relativeInsideRoot('/work/repo', '/work/repo/src/app.ts', 'linux'), 'src/app.ts')
    assert.equal(relativeInsideRoot('/work/repo/', '/work/repo/src/app.ts', 'linux'), 'src/app.ts')
    assert.equal(relativeInsideRoot('/work/repo', '/work/repo-other/src/app.ts', 'linux'), null)
    assert.equal(relativeInsideRoot('/work/repo', '/etc/passwd', 'linux'), null)
  })
})
