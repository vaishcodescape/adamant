import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { parseStatusPorcelain } from '../../apps/desktop/src/main/workspace-file-rules.mts'
import { stashChanges, undoPaths } from '../../apps/desktop/src/main/workspace-undo.mts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'adamant-undo-'))
  const git = (args: readonly string[], input?: string): string =>
    execFileSync('git', [...args], { cwd: root, encoding: 'utf8', input, windowsHide: true })
  git(['init', '--quiet'])
  git(['config', 'core.autocrlf', 'false'])
  git(['config', 'user.name', 'Undo Test'])
  git(['config', 'user.email', 'undo@example.test'])
  writeFileSync(join(root, 'edit.txt'), 'base\n')
  writeFileSync(join(root, 'rename.txt'), 'rename base\n')
  writeFileSync(join(root, 'delete.txt'), 'delete base\n')
  writeFileSync(join(root, '.gitignore'), 'ignored.txt\n')
  git(['add', '.'])
  git(['commit', '--quiet', '-m', 'Base'])
  const status = () => ({
    ...parseStatusPorcelain(git(['status', '--porcelain=v1', '-z', '-uall'])),
    truncated: false,
  })
  return {
    root,
    git,
    status,
    run: async (args: readonly string[], input?: string) => git(args, input),
  }
}

describe('Undo all changes', () => {
  it('backs up staged, unstaged, deleted, renamed and new files, preserving the index on recovery', async () => {
    const { root, git, status, run } = fixture()
    try {
      writeFileSync(join(root, 'edit.txt'), 'staged\n')
      git(['add', 'edit.txt'])
      writeFileSync(join(root, 'edit.txt'), 'unstaged\n')
      git(['mv', 'rename.txt', 'renamed.txt'])
      rmSync(join(root, 'delete.txt'))
      writeFileSync(join(root, 'new [file].txt'), 'new\n')
      writeFileSync(join(root, '-staged.txt'), 'staged new\n')
      git(['add', '--', '-staged.txt'])
      writeFileSync(join(root, '-staged.txt'), 'edited new\n')
      writeFileSync(join(root, 'ignored.txt'), 'keep\n')
      const before = status()
      await stashChanges(undoPaths(before), before, 'Adamant Undo all test', run)
      assert.equal(git(['status', '--porcelain=v1', '-uall']), '')
      assert.equal(readFileSync(join(root, 'edit.txt'), 'utf8'), 'base\n')
      assert.equal(readFileSync(join(root, 'delete.txt'), 'utf8'), 'delete base\n')
      assert.equal(existsSync(join(root, 'rename.txt')), true)
      assert.equal(existsSync(join(root, 'renamed.txt')), false)
      assert.equal(existsSync(join(root, 'new [file].txt')), false)
      assert.equal(existsSync(join(root, '-staged.txt')), false)
      assert.equal(readFileSync(join(root, 'ignored.txt'), 'utf8'), 'keep\n')
      assert.match(git(['stash', 'list']), /Adamant Undo all test/)
      git(['stash', 'apply', '--index', 'stash@{0}'])
      assert.equal(readFileSync(join(root, 'edit.txt'), 'utf8'), 'unstaged\n')
      assert.equal(git(['show', ':edit.txt']), 'staged\n')
      assert.equal(readFileSync(join(root, 'new [file].txt'), 'utf8'), 'new\n')
      assert.equal(readFileSync(join(root, '-staged.txt'), 'utf8'), 'edited new\n')
      assert.equal(git(['show', ':-staged.txt']), 'staged new\n')
      assert.equal(existsSync(join(root, 'delete.txt')), false)
      assert.deepEqual(status(), before)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses a stale or incomplete list before writing anything', async () => {
    const { root, status } = fixture()
    try {
      writeFileSync(join(root, 'edit.txt'), 'my work\n')
      const current = status()
      const run = async (): Promise<string> => {
        throw new Error('Must not write')
      }
      await assert.rejects(stashChanges(['other.txt'], current, 'test', run), /list changed/)
      await assert.rejects(stashChanges([], current, 'test', run), /list changed/)
      await assert.rejects(
        stashChanges(['edit.txt'], { ...current, truncated: true }, 'test', run),
        /list changed/,
      )
      assert.equal(readFileSync(join(root, 'edit.txt'), 'utf8'), 'my work\n')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('leaves the checkout intact when the backup fails', async () => {
    const { root, git, status } = fixture()
    try {
      writeFileSync(join(root, 'edit.txt'), 'my work\n')
      const current = status()
      await assert.rejects(
        stashChanges(undoPaths(current), current, 'test', async () => {
          throw new Error('Backup failed')
        }),
        /Backup failed/,
      )
      assert.equal(readFileSync(join(root, 'edit.txt'), 'utf8'), 'my work\n')
      assert.equal(git(['stash', 'list']), '')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses merge conflicts before attempting the backup', async () => {
    const { root, status } = fixture()
    try {
      const conflict = {
        ...status(),
        changed: [
          {
            path: 'edit.txt',
            previousPath: null,
            status: 'U' as const,
            additions: null,
            deletions: null,
          },
        ],
      }
      await assert.rejects(
        stashChanges(['edit.txt'], conflict, 'test', async () => {
          throw new Error('Must not write')
        }),
        /Resolve the merge conflicts/,
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
