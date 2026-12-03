// White-box tests for the workspace file layer (apps/desktop/src/main/workspace-files.ts) against a
// real git repository in a temp folder: only saved folders are read, only files git lists are
// opened, and no path, link or ignored file leads outside the folder.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import type * as WorkspaceFiles from '../../../apps/desktop/src/main/workspace-files.ts'
import { installElectronMock, resetElectronMock } from '../../helpers/electron-mock.ts'

installElectronMock()

const scratch = mkdtempSync(join(tmpdir(), 'adamant-files-'))
const repo = join(scratch, 'repo')
const outside = join(scratch, 'outside')
const userData = join(scratch, 'user-data')
const state = resetElectronMock({ userDataDir: userData })

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8' })

function write(relative: string, content: string | Buffer) {
  const path = join(repo, ...relative.split('/'))
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

/** Symbolic links need Developer Mode on Windows; those cases are skipped without it. */
function tryLink(target: string, relative: string): boolean {
  try {
    symlinkSync(target, join(repo, ...relative.split('/')))
    return true
  } catch {
    return false
  }
}

let files: typeof WorkspaceFiles
let linksWork = false

before(async () => {
  mkdirSync(repo, { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'secret.txt'), 'outside the folder\n')
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  write('.gitignore', '.env\nbuild/\n')
  write('src/app.ts', 'export const one = 1\n')
  write('src/util/math.ts', 'export const add = (a: number, b: number) => a + b\n')
  write('README.md', '# Demo\n')
  write('logo.bin', Buffer.from([0, 1, 2, 3, 0, 255]))
  git('add', '.')
  git('commit', '-q', '-m', 'initial')
  // Working-tree changes: one staged, one unstaged, one untracked, one ignored.
  write('src/app.ts', 'export const one = 1\nexport const two = 2\n')
  write('README.md', '# Demo\n\nMore.\n')
  git('add', 'README.md')
  write('notes/todo.txt', 'first\nsecond\nthird\n')
  write('.env', 'TOKEN=do-not-read\n')
  write('build/out.js', 'compiled\n')
  mkdirSync(join(repo, 'empty-dir'))
  linksWork = tryLink(join(outside, 'secret.txt'), 'escape.txt')
  if (linksWork) git('add', 'escape.txt')
  writeFileSync(join(userData, 'workspaces.json'), JSON.stringify([repo]))
  files = await import('../../../apps/desktop/src/main/workspace-files.ts')
})

after(() => rmSync(scratch, { recursive: true, force: true }))

describe('workspace files: which folders may be read', () => {
  it('resolves a saved workspace to its real path', async () => {
    const folder = await files.resolveFolder(repo)
    assert.equal(folder.root, realpathSync(repo))
    assert.equal(folder.workspacePath, repo)
    assert.equal(folder.isWorktree, false)
  })

  it('refuses a relative path, a missing folder and a folder that is not saved', async () => {
    await assert.rejects(files.resolveFolder('repo'), /not one of your folders/)
    await assert.rejects(files.resolveFolder(join(scratch, 'gone')), /no longer on disk/)
    await assert.rejects(files.resolveFolder(outside), /not one of your folders/)
  })

  it('finds a worktree git lists for a saved workspace', async () => {
    const tree = join(scratch, 'feature-tree')
    git('worktree', 'add', '-q', '-b', 'feature', tree)
    const folder = await files.resolveFolder(tree)
    assert.equal(folder.isWorktree, true)
    assert.equal(folder.workspacePath, repo)
    const info = await files.getWorkspaceFolder(tree)
    assert.equal(info.branch, 'feature')
    assert.equal(info.workspaceName, 'repo')
    assert.equal(info.remote, null)
  })

  it('names the branch of the workspace itself', async () => {
    const info = await files.getWorkspaceFolder(repo)
    assert.equal(info.branch, 'main')
    assert.equal(info.isWorktree, false)
  })
})

describe('workspace files: status and diffs', () => {
  it('groups staged, changed and untracked files with line counts', async () => {
    const status = await files.getWorkspaceStatus(repo)
    const byPath = (list: readonly { path: string }[]) => list.map((file) => file.path)
    assert.deepEqual(byPath(status.staged), linksWork ? ['README.md', 'escape.txt'] : ['README.md'])
    assert.ok(byPath(status.changed).includes('src/app.ts'))
    assert.ok(byPath(status.untracked).includes('notes/todo.txt'))
    assert.ok(!byPath(status.untracked).includes('.env'), 'ignored files are not changes')
    const todo = status.untracked.find((file) => file.path === 'notes/todo.txt')
    assert.equal(todo?.additions, 3)
    const app = status.changed.find((file) => file.path === 'src/app.ts')
    assert.equal(app?.additions, 1)
    assert.equal(app?.deletions, 0)
    assert.equal(status.truncated, false)
  })

  it('shows unstaged and untracked changes, and staged ones on their own', async () => {
    const working = await files.getWorkspaceDiff({ folder: repo, path: null, scope: 'unstaged' })
    assert.match(working.diff, /\+export const two = 2/)
    assert.match(working.diff, /notes\/todo\.txt/)
    assert.doesNotMatch(working.diff, /do-not-read/)
    const staged = await files.getWorkspaceDiff({ folder: repo, path: null, scope: 'staged' })
    assert.match(staged.diff, /\+More\./)
    assert.doesNotMatch(staged.diff, /export const two/)
    const one = await files.getWorkspaceDiff({
      folder: repo,
      path: 'src/app.ts',
      scope: 'unstaged',
    })
    assert.match(one.diff, /src\/app\.ts/)
    assert.doesNotMatch(one.diff, /todo\.txt/)
  })

  it('refuses a diff path that climbs out of the folder', async () => {
    await assert.rejects(
      files.getWorkspaceDiff({ folder: repo, path: '../outside/secret.txt', scope: 'unstaged' }),
      /not inside the folder/,
    )
  })
})

describe('workspace files: tree and search', () => {
  it('lists the top level with folders git does not ignore, and never .git', async () => {
    const listing = await files.listWorkspaceDirectory(repo, '')
    const names = listing.entries.map((entry) => entry.name)
    for (const name of ['src', 'README.md', 'notes', 'empty-dir'])
      assert.ok(names.includes(name), name)
    for (const name of ['.git', '.env', 'build']) assert.ok(!names.includes(name), name)
  })

  it('lists a subfolder and refuses one outside', async () => {
    const listing = await files.listWorkspaceDirectory(repo, 'src')
    assert.deepEqual(listing.entries.map((entry) => entry.name).sort(), ['app.ts', 'util'])
    await assert.rejects(files.listWorkspaceDirectory(repo, '../outside'), /not inside/)
  })

  it('reports which paths git ignores', async () => {
    const root = realpathSync(repo)
    const ignored = await files.ignoredPaths(root, ['.env', 'build', 'src'])
    assert.deepEqual([...(ignored ?? [])].sort(), ['.env', 'build'])
    assert.deepEqual([...((await files.ignoredPaths(root, [])) ?? [])], [])
  })

  it('searches listed files only, and an empty query finds nothing', async () => {
    const found = await files.searchWorkspaceFiles(repo, 'math')
    assert.deepEqual(found.paths, ['src/util/math.ts'])
    assert.deepEqual((await files.searchWorkspaceFiles(repo, 'env')).paths.includes('.env'), false)
    assert.deepEqual(await files.searchWorkspaceFiles(repo, '   '), { paths: [], truncated: false })
    files.forgetFolderListing(realpathSync(repo))
    assert.deepEqual((await files.searchWorkspaceFiles(repo, 'todo')).paths, ['notes/todo.txt'])
  })
})

describe('workspace files: reading one file', () => {
  it('reads a listed text file with its revision', async () => {
    const content = await files.readWorkspaceFile(repo, 'src/app.ts')
    assert.equal(content.state, 'text')
    if (content.state !== 'text') return
    assert.match(content.text, /export const two/)
    assert.equal(content.editable, true)
    assert.match(content.revision, /\S/)
  })

  it('says binary for a binary file and too-large past the limit', async () => {
    assert.equal((await files.readWorkspaceFile(repo, 'logo.bin')).state, 'binary')
    write('big.txt', 'x'.repeat(512 * 1024 + 1))
    git('add', 'big.txt')
    const big = await files.readWorkspaceFile(repo, 'big.txt')
    assert.equal(big.state, 'too-large')
  })

  it('never opens an ignored file, a path outside, or something git does not list', async () => {
    await assert.rejects(files.readWorkspaceFile(repo, '.env'), /not one git lists/)
    await assert.rejects(files.readWorkspaceFile(repo, '../outside/secret.txt'), /not inside/)
    await assert.rejects(
      files.readWorkspaceFile(repo, '.git/config'),
      /not one git lists|not inside/,
    )
  })

  it('reports a listed file that was deleted as missing', async () => {
    write('soon-gone.txt', 'bye\n')
    git('add', 'soon-gone.txt')
    rmSync(join(repo, 'soon-gone.txt'))
    assert.deepEqual(await files.readWorkspaceFile(repo, 'soon-gone.txt'), { state: 'missing' })
    await assert.rejects(files.revealWorkspaceFile(repo, 'soon-gone.txt'), /no longer on disk/)
  })

  it('reveals a listed file in the system file manager', async () => {
    await files.revealWorkspaceFile(repo, 'README.md')
    assert.equal(state.shownInFolder.at(-1), join(realpathSync(repo), 'README.md'))
  })

  it('refuses a tracked link that points outside the folder', async (t) => {
    if (!linksWork) return t.skip('symbolic links are not available here')
    await assert.rejects(files.readWorkspaceFile(repo, 'escape.txt'), /outside the folder/)
  })
})
