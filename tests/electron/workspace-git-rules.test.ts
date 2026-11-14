import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import type { GitHunk } from '@adamant/desktop-contract'
import {
  BRANCH_FORMAT,
  commitMessageProblem,
  commitSummary,
  describeWriteFailure,
  hunkPatch,
  parseBranches,
} from '../../apps/desktop/src/main/workspace-git-rules.mts'
import { parseUnifiedDiff } from '../../apps/desktop/src/renderer/lib/diff/parse-unified-diff.ts'

const hunk = (lines: GitHunk['lines'], oldStart = 3, newStart = 3): GitHunk => ({
  oldStart,
  newStart,
  lines,
})

describe('hunkPatch', () => {
  it('builds a one-file patch and counts the header from the lines', () => {
    const patch = hunkPatch(
      'src/a.ts',
      hunk([
        { kind: 'context', text: 'one' },
        { kind: 'del', text: 'two' },
        { kind: 'add', text: 'TWO' },
        { kind: 'add', text: 'extra' },
        { kind: 'context', text: 'three' },
      ]),
    )
    assert.equal(
      patch,
      [
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -3,3 +3,4 @@',
        ' one',
        '-two',
        '+TWO',
        '+extra',
        ' three',
        '',
      ].join('\n'),
    )
  })

  it('keeps git’s no-newline marker and nothing else as a meta line', () => {
    const patch = hunkPatch(
      'a.ts',
      hunk([
        { kind: 'del', text: 'x' },
        { kind: 'meta', text: '\\ No newline at end of file' },
        { kind: 'add', text: 'y' },
      ]),
    )
    assert.ok(patch?.includes('\n\\ No newline at end of file\n'))
    assert.equal(
      hunkPatch(
        'a.ts',
        hunk([
          { kind: 'meta', text: 'diff --git a/x b/x' },
          { kind: 'add', text: 'y' },
        ]),
      ),
      null,
    )
  })

  it('refuses a hunk with no change, a line holding a newline, or a path git would quote', () => {
    assert.equal(hunkPatch('a.ts', hunk([{ kind: 'context', text: 'same' }])), null)
    assert.equal(hunkPatch('a.ts', hunk([{ kind: 'add', text: 'a\n+++ b/other' }])), null)
    assert.equal(hunkPatch('we"ird.ts', hunk([{ kind: 'add', text: 'y' }])), null)
    assert.equal(hunkPatch('a.ts', hunk([{ kind: 'add', text: 'y' }], -1)), null)
  })
})

describe('commit messages', () => {
  it('refuses an empty or NUL-holding message', () => {
    assert.equal(commitMessageProblem('  \n '), 'Write a commit message first.')
    assert.equal(commitMessageProblem('a\0b'), 'A commit message cannot hold a NUL character.')
    assert.equal(commitMessageProblem('Fix the totals'), null)
  })

  it('takes the first line as the summary', () => {
    assert.equal(commitSummary('\n Fix totals \n\nLonger body'), 'Fix totals')
  })
})

describe('parseBranches', () => {
  it('reads the current branch, upstream and distance, current first', () => {
    const field = '\x1f'
    const output = [
      [' ', 'feature/b', 'origin/feature/b', 'behind 2'].join(field),
      ['*', 'main', 'origin/main', 'ahead 1, behind 3'].join(field),
      [' ', 'alpha', '', ''].join(field),
    ].join('\n')
    assert.deepEqual(parseBranches(output), [
      { name: 'main', current: true, upstream: 'origin/main', ahead: 1, behind: 3 },
      { name: 'alpha', current: false, upstream: null, ahead: 0, behind: 0 },
      { name: 'feature/b', current: false, upstream: 'origin/feature/b', ahead: 0, behind: 2 },
    ])
  })
})

describe('describeWriteFailure', () => {
  it('names what a person can act on, without passing git’s output through', () => {
    assert.match(describeWriteFailure('commit', '*** Please tell me who you are.'), /user\.name/)
    assert.match(
      describeWriteFailure('commit', 'husky - pre-commit hook exited with code 1'),
      /hook/,
    )
    assert.match(
      describeWriteFailure(
        'switch',
        'error: Your local changes to the following files would be overwritten by checkout:\n\tsecret/path.ts',
      ),
      /overwrite uncommitted changes/,
    )
    assert.ok(
      !describeWriteFailure('switch', 'secret/path.ts would be overwritten').includes('secret'),
    )
    assert.match(
      describeWriteFailure('stage', "fatal: Unable to create '/r/.git/index.lock'"),
      /Another git command/,
    )
  })
})

// The real thing: what the panel stages through `git apply --cached` must be what git accepts,
// and must move only the chosen hunk.
describe('hunk staging against git', () => {
  const repo = mkdtempSync(join(tmpdir(), 'adamant-git-'))
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      cwd: repo,
      encoding: 'utf8',
    })
  const apply = (patch: string, reverse: boolean): void => {
    execFileSync('git', ['apply', '--cached', ...(reverse ? ['--reverse'] : []), '-'], {
      cwd: repo,
      input: patch,
    })
  }
  after(() => rmSync(repo, { recursive: true, force: true }))

  git('init', '-q', '-b', 'main')
  const original =
    Array.from({ length: 30 }, (_, index) => `line ${String(index + 1)}`).join('\n') + '\n'
  writeFileSync(join(repo, 'a.txt'), original)
  git('add', 'a.txt')
  git('commit', '-q', '-m', 'init')
  writeFileSync(
    join(repo, 'a.txt'),
    original.replace('line 3\n', 'line THREE\n').replace('line 27\n', 'line 27\nline 27b\n'),
  )

  it('stages one hunk of two, and only that one', () => {
    const [file] = parseUnifiedDiff(git('diff', '--no-color'))
    assert.equal(file?.hunks.length, 2)
    const first = file?.hunks[0]
    assert.ok(first !== undefined)
    const patch = hunkPatch('a.txt', {
      oldStart: first.oldStart,
      newStart: first.newStart,
      lines: [...first.lines],
    })
    assert.ok(patch !== null)
    apply(patch, false)
    assert.match(git('diff', '--cached', '--no-color'), /\+line THREE/)
    assert.doesNotMatch(git('diff', '--cached', '--no-color'), /line 27b/)
    assert.match(git('diff', '--no-color'), /\+line 27b/)
  })

  it('unstages that hunk by reversing the staged diff, leaving the file on disk alone', () => {
    const [file] = parseUnifiedDiff(git('diff', '--cached', '--no-color'))
    const first = file?.hunks[0]
    assert.ok(first !== undefined)
    const patch = hunkPatch('a.txt', {
      oldStart: first.oldStart,
      newStart: first.newStart,
      lines: [...first.lines],
    })
    assert.ok(patch !== null)
    apply(patch, true)
    assert.equal(git('diff', '--cached', '--no-color'), '')
    assert.match(readFileSync(join(repo, 'a.txt'), 'utf8'), /line THREE/)
  })

  it('lists branches in the format the parser reads', () => {
    git('branch', 'feature/x')
    const branches = parseBranches(git('for-each-ref', `--format=${BRANCH_FORMAT}`, 'refs/heads'))
    assert.deepEqual(
      branches.map((branch) => [branch.name, branch.current]),
      [
        ['main', true],
        ['feature/x', false],
      ],
    )
  })
})
