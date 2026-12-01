import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { isResolvedInside } from '../../server/agent/local-git-provider.ts'
import { isRepositoryRelativePath } from '../../server/agent/repair-tools.ts'

describe('repository paths on Windows', () => {
  it('accepts a file whose resolved path differs in case or slash from the worktree', () => {
    assert.equal(isResolvedInside('C:\\Repo', 'c:\\repo\\src\\app.ts', path.win32), true)
    assert.equal(isResolvedInside('C:\\repo', 'C:\\repo-other\\src\\app.ts', path.win32), false)
    assert.equal(isResolvedInside('C:\\repo', 'D:\\repo\\src\\app.ts', path.win32), false)
  })

  it('accepts a backslash path and refuses a drive path or parent traversal', () => {
    assert.equal(isRepositoryRelativePath('src\\app.ts'), true)
    assert.equal(isRepositoryRelativePath('C:\\src\\app.ts'), false)
    assert.equal(isRepositoryRelativePath('..\\secret.ts'), false)
    assert.equal(isRepositoryRelativePath('/etc/passwd'), false)
  })
})
