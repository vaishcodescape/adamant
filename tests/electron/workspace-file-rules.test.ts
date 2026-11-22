import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Worktree } from '@adamant/desktop-contract'
import {
  countLines,
  cutAtLineEnd,
  defaultBranchFromOriginHead,
  directoryChildren,
  directorySegments,
  isFullCommitSha,
  isPlainRefName,
  joinDiffs,
  looksBinary,
  parseNumstat,
  parseStatusPorcelain,
  relativePathSegments,
  searchPaths,
  splitNul,
  sweepVerdict,
  untrackedFileDiff,
  withLineCounts,
} from '../../apps/desktop/src/main/workspace-file-rules.mts'

const SHA = '1234abc1234abc1234abc1234abc1234abc1234a'

describe('workspace files: a path inside a folder', () => {
  it('accepts a path as git prints one and returns its names', () => {
    assert.deepEqual(relativePathSegments('src/app/main.ts'), ['src', 'app', 'main.ts'])
    assert.deepEqual(relativePathSegments('README.md'), ['README.md'])
    assert.deepEqual(relativePathSegments('docs/a file with spaces.md'), [
      'docs',
      'a file with spaces.md',
    ])
    assert.deepEqual(relativePathSegments('.github/workflows/ci.yml'), [
      '.github',
      'workflows',
      'ci.yml',
    ])
  })

  it('refuses anything that could name a place outside the folder', () => {
    for (const path of [
      '/etc/passwd',
      '../secrets',
      'src/../../secrets',
      'src/./main.ts',
      'src//main.ts',
      'src/',
      'C:/Windows/system.ini',
      'c:secrets',
      'src\\main.ts',
      '..\\secrets',
      'a\0b',
      '',
    ]) {
      assert.equal(relativePathSegments(path), null, path)
    }
  })

  it('refuses git’s own directory, at any depth and in any case', () => {
    assert.equal(relativePathSegments('.git/config'), null)
    assert.equal(relativePathSegments('.GIT/config'), null)
    assert.equal(relativePathSegments('vendor/lib/.git/config'), null)
    assert.equal(relativePathSegments('.git'), null)
    // A name that only starts like it is an ordinary file.
    assert.deepEqual(relativePathSegments('.gitignore'), ['.gitignore'])
  })

  it('refuses a value that is not a string, or is too long to be a path', () => {
    assert.equal(relativePathSegments(null), null)
    assert.equal(relativePathSegments(42), null)
    assert.equal(relativePathSegments(['src']), null)
    assert.equal(relativePathSegments('a'.repeat(4097)), null)
  })

  it('a directory may be the folder itself, and is otherwise held to the same rule', () => {
    assert.deepEqual(directorySegments(''), [])
    assert.deepEqual(directorySegments('src/app'), ['src', 'app'])
    assert.equal(directorySegments('../up'), null)
    assert.equal(directorySegments('.git'), null)
  })
})

describe('workspace files: git status', () => {
  it('splits NUL-separated output without a trailing empty field', () => {
    assert.deepEqual(splitNul('a\0b\0'), ['a', 'b'])
    assert.deepEqual(splitNul('a\0b'), ['a', 'b'])
    assert.deepEqual(splitNul(''), [])
  })

  it('groups files into staged, changed and untracked with their letters', () => {
    const groups = parseStatusPorcelain(
      ['M  staged.ts', ' M changed.ts', 'A  added.ts', ' D deleted.ts', '?? new.ts', ''].join('\0'),
    )
    assert.deepEqual(
      groups.staged.map((file) => `${file.status} ${file.path}`),
      ['M staged.ts', 'A added.ts'],
    )
    assert.deepEqual(
      groups.changed.map((file) => `${file.status} ${file.path}`),
      ['M changed.ts', 'D deleted.ts'],
    )
    assert.deepEqual(
      groups.untracked.map((file) => `${file.status} ${file.path}`),
      ['? new.ts'],
    )
  })

  it('lists a file changed in the index and on disk in both groups', () => {
    const groups = parseStatusPorcelain('MM both.ts\0')
    assert.deepEqual(
      groups.staged.map((file) => file.path),
      ['both.ts'],
    )
    assert.deepEqual(
      groups.changed.map((file) => file.path),
      ['both.ts'],
    )
  })

  it('reads a rename with the path it came from, and keeps the next entry in step', () => {
    const groups = parseStatusPorcelain('R  new/name.ts\0old/name.ts\0 M after.ts\0')
    assert.deepEqual(groups.staged, [
      {
        path: 'new/name.ts',
        previousPath: 'old/name.ts',
        status: 'R',
        additions: null,
        deletions: null,
      },
    ])
    assert.deepEqual(
      groups.changed.map((file) => file.path),
      ['after.ts'],
    )
  })

  it('lists a merge conflict once, under changed, as U', () => {
    const groups = parseStatusPorcelain('UU conflict.ts\0AA both-added.ts\0')
    assert.equal(groups.staged.length, 0)
    assert.deepEqual(
      groups.changed.map((file) => `${file.status} ${file.path}`),
      ['U conflict.ts', 'U both-added.ts'],
    )
  })

  it('keeps a path with spaces whole, and skips ignored files and stray fields', () => {
    const groups = parseStatusPorcelain('?? docs/a b c.md\0!! node_modules/x\0junk\0\0')
    assert.deepEqual(
      groups.untracked.map((file) => file.path),
      ['docs/a b c.md'],
    )
    assert.equal(groups.staged.length + groups.changed.length, 0)
  })

  it('reads line counts, renames and binary files from numstat', () => {
    const counts = parseNumstat(
      ['3\t1\tsrc/a.ts', '-\t-\tlogo.png', '5\t0\t', 'old.ts', 'new.ts', '0\t2\tb c.ts', ''].join(
        '\0',
      ),
    )
    assert.deepEqual(counts.get('src/a.ts'), { additions: 3, deletions: 1 })
    assert.deepEqual(counts.get('logo.png'), { additions: null, deletions: null })
    assert.deepEqual(counts.get('new.ts'), { additions: 5, deletions: 0 })
    assert.equal(counts.has('old.ts'), false)
    assert.deepEqual(counts.get('b c.ts'), { additions: 0, deletions: 2 })
  })

  it('puts the counts on the files numstat named and leaves the others alone', () => {
    const { changed } = parseStatusPorcelain(' M a.ts\0 M b.ts\0')
    const counted = withLineCounts(changed, parseNumstat('4\t2\ta.ts\0'))
    assert.deepEqual(
      counted.map((file) => [file.path, file.additions, file.deletions]),
      [
        ['a.ts', 4, 2],
        ['b.ts', null, null],
      ],
    )
  })

  it('counts the lines a new file adds, with or without a final newline', () => {
    assert.equal(countLines(''), 0)
    assert.equal(countLines('one\n'), 1)
    assert.equal(countLines('one\ntwo'), 2)
    assert.equal(countLines('one\n\nthree\n'), 3)
  })
})

describe('workspace files: file contents', () => {
  it('calls a file with a NUL near its start binary, and plain text not', () => {
    assert.equal(looksBinary(new TextEncoder().encode('const a = 1\n')), false)
    assert.equal(looksBinary(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), true)
    assert.equal(looksBinary(new Uint8Array(0)), false)
  })

  it('only looks at the first 8000 bytes, as git does', () => {
    const late = new Uint8Array(9000).fill(65)
    late[8500] = 0
    assert.equal(looksBinary(late), false)
    late[7999] = 0
    assert.equal(looksBinary(late), true)
  })
})

describe('workspace files: the diff of an untracked file', () => {
  it('writes it the way git writes a new file', () => {
    assert.equal(
      untrackedFileDiff('src/new.ts', 'one\ntwo\n'),
      [
        'diff --git a/src/new.ts b/src/new.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/src/new.ts',
        '@@ -0,0 +1,2 @@',
        '+one',
        '+two',
        '',
      ].join('\n'),
    )
  })

  it('says when the file does not end with a newline', () => {
    const diff = untrackedFileDiff('a.txt', 'last line')
    assert.ok(diff.endsWith('+last line\n\\ No newline at end of file\n'))
    assert.ok(diff.includes('@@ -0,0 +1,1 @@'))
  })

  it('has no hunk for an empty file and a binary notice for one that is not text', () => {
    assert.equal(
      untrackedFileDiff('empty.txt', ''),
      'diff --git a/empty.txt b/empty.txt\nnew file mode 100644\n',
    )
    assert.ok(
      untrackedFileDiff('logo.png', null).endsWith(
        'Binary files /dev/null and b/logo.png differ\n',
      ),
    )
  })

  it('quotes a path a diff header could not otherwise carry', () => {
    const diff = untrackedFileDiff('odd\tname.txt', 'x\n')
    assert.ok(diff.startsWith('diff --git "a/odd\\tname.txt" "b/odd\\tname.txt"\n'))
    assert.ok(diff.includes('+++ "b/odd\\tname.txt"\n'))
  })

  it('cuts output back to its last whole line', () => {
    assert.equal(cutAtLineEnd('+one\n+two\n+thr'), '+one\n+two\n')
    assert.equal(cutAtLineEnd('+one\n'), '+one\n')
    assert.equal(cutAtLineEnd('no newline at all'), '')
  })

  it('joins diffs up to the limit and says when one was left out', () => {
    assert.deepEqual(joinDiffs(['a\n', '', 'b'], 100), { diff: 'a\nb\n', truncated: false })
    const cut = joinDiffs(['aaaa\n', 'bbbbbbbbbb\n', 'cc\n'], 9)
    // The part that does not fit is dropped whole; a later, smaller one still fits.
    assert.deepEqual(cut, { diff: 'aaaa\ncc\n', truncated: true })
  })
})

describe('workspace files: the file tree', () => {
  const PATHS = [
    'README.md',
    'src/main.ts',
    'src/app/view.tsx',
    'src/app/model.ts',
    'src/Zebra.ts',
    'docs/guide.md',
    'package.json',
  ]

  it('lists one level: folders first, each by name', () => {
    assert.deepEqual(directoryChildren(PATHS, '', 100), {
      entries: [
        { name: 'docs', path: 'docs', kind: 'directory' },
        { name: 'src', path: 'src', kind: 'directory' },
        { name: 'package.json', path: 'package.json', kind: 'file' },
        { name: 'README.md', path: 'README.md', kind: 'file' },
      ],
      truncated: false,
    })
  })

  it('lists a folder’s own children with paths from the top', () => {
    assert.deepEqual(
      directoryChildren(PATHS, 'src', 100).entries.map((entry) => `${entry.kind} ${entry.path}`),
      ['directory src/app', 'file src/main.ts', 'file src/Zebra.ts'],
    )
  })

  it('matches whole names, so one folder is not listed under another that starts like it', () => {
    const entries = directoryChildren(['src/a.ts', 'src-old/b.ts'], 'src', 100).entries
    assert.deepEqual(
      entries.map((entry) => entry.path),
      ['src/a.ts'],
    )
  })

  it('names a folder once however many files are under it, and says when it cut the list', () => {
    const many = Array.from({ length: 5 }, (_, n) => `pkg/file-${String(n)}.ts`)
    assert.equal(directoryChildren(many, '', 100).entries.length, 1)
    const cut = directoryChildren(many, 'pkg', 3)
    assert.equal(cut.entries.length, 3)
    assert.equal(cut.truncated, true)
  })

  it('finds files by every word typed, without case, file-name matches first', () => {
    const found = searchPaths(PATHS, 'MODEL', 10)
    assert.deepEqual(found, { paths: ['src/app/model.ts'], truncated: false })
    // "app" is in a folder name for both; "view" narrows it to one.
    assert.deepEqual(searchPaths(PATHS, 'app view', 10).paths, ['src/app/view.tsx'])
    const ranked = searchPaths(['docs/main/notes.md', 'src/main.ts'], 'main', 10).paths
    assert.deepEqual(ranked, ['src/main.ts', 'docs/main/notes.md'])
  })

  it('returns nothing for an empty search and caps a long result', () => {
    assert.deepEqual(searchPaths(PATHS, '   ', 10), { paths: [], truncated: false })
    const capped = searchPaths(PATHS, 's', 2)
    assert.equal(capped.paths.length, 2)
    assert.equal(capped.truncated, true)
  })
})

describe('workspace files: refs', () => {
  it('reads the default branch from origin/HEAD', () => {
    assert.equal(defaultBranchFromOriginHead('origin/main\n'), 'main')
    assert.equal(defaultBranchFromOriginHead('origin/release/2026\n'), 'release/2026')
    assert.equal(defaultBranchFromOriginHead('main\n'), null)
    assert.equal(defaultBranchFromOriginHead('origin/\n'), null)
    assert.equal(defaultBranchFromOriginHead('origin/--upload-pack=x\n'), null)
  })

  it('accepts only names and ids that are safe to pass back to git', () => {
    assert.equal(isPlainRefName('main'), true)
    assert.equal(isPlainRefName('feat/tabs'), true)
    assert.equal(isPlainRefName('-rf'), false)
    assert.equal(isPlainRefName('a..b'), false)
    assert.equal(isPlainRefName('a b'), false)
    assert.equal(isFullCommitSha(SHA), true)
    assert.equal(isFullCommitSha(SHA.slice(0, 12)), false)
    assert.equal(isFullCommitSha(`${SHA} --all`), false)
  })
})

describe('workspace files: sweep evidence', () => {
  const worktree = (patch: Partial<Worktree>): Worktree => ({
    path: '/Users/a/.adamant/worktrees/acme__app/brave-otter',
    branch: 'adamant-local/brave-otter',
    sourceBranch: null,
    head: SHA,
    isMain: false,
    managed: true,
    locked: false,
    prunable: false,
    dirtyCount: 0,
    ...patch,
  })
  const judge = (
    patch: Partial<Worktree>,
    facts: {
      folderExists?: boolean
      defaultBranch?: string | null
      containment?: 'contained' | 'not-contained' | 'unknown'
    } = {},
  ) =>
    sweepVerdict({
      worktree: worktree(patch),
      folderExists: facts.folderExists ?? true,
      defaultBranch: facts.defaultBranch === undefined ? 'main' : facts.defaultBranch,
      containment: facts.containment ?? 'contained',
    })

  it('offers a clean worktree whose branch is already in the default branch', () => {
    assert.deepEqual(judge({}), {
      removable: true,
      reason: 'No changes, and adamant-local/brave-otter is already in main.',
    })
    assert.equal(judge({ branch: null }).reason, 'No changes, and its commit is already in main.')
  })

  it('offers a worktree whose folder is gone', () => {
    assert.deepEqual(judge({ prunable: true, dirtyCount: null }, { folderExists: false }), {
      removable: true,
      reason: 'Its folder is gone; only git’s record of it is left.',
    })
  })

  it('keeps a worktree with uncommitted changes, however merged its branch is', () => {
    assert.deepEqual(judge({ dirtyCount: 1 }), {
      removable: false,
      reason: 'Has 1 uncommitted change.',
    })
    assert.equal(judge({ dirtyCount: 12 }).reason, 'Has 12 uncommitted changes.')
  })

  it('keeps a clean worktree whose commits are not in the default branch', () => {
    assert.deepEqual(judge({}, { containment: 'not-contained' }), {
      removable: false,
      reason: 'Has commits that are not in main.',
    })
  })

  it('keeps a worktree whenever git could not answer', () => {
    assert.equal(judge({}, { containment: 'unknown' }).removable, false)
    assert.equal(judge({ dirtyCount: null }).removable, false)
    assert.deepEqual(judge({}, { defaultBranch: null }), {
      removable: false,
      reason: 'The repository’s default branch could not be found.',
    })
  })

  it('never offers the main checkout, a worktree Adamant did not create, or a locked one', () => {
    assert.equal(judge({ isMain: true, managed: false }).removable, false)
    assert.deepEqual(judge({ managed: false }), {
      removable: false,
      reason: 'Adamant did not create this worktree.',
    })
    assert.equal(judge({ locked: true }).removable, false)
    // Even one whose folder is gone: a lock is the user saying keep it.
    assert.equal(judge({ locked: true, prunable: true }, { folderExists: false }).removable, false)
  })

  it('keeps a worktree git calls broken while its folder is still there', () => {
    assert.deepEqual(judge({ prunable: true }, { folderExists: true }), {
      removable: false,
      reason: 'Git reports it as broken. Repair or prune it with git first.',
    })
    assert.equal(judge({}, { folderExists: false }).removable, false)
  })
})
