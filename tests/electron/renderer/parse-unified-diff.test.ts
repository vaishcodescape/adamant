import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { parseUnifiedDiff } = await import(`${SRC}/lib/diff/parse-unified-diff.ts`)

interface Line {
  kind: string
  text: string
  oldNumber: number | null
  newNumber: number | null
}

const GIT_DIFF = `diff --git a/server/auth/token.py b/server/auth/token.py
index 3f1c2aa..9b7d410 100644
--- a/server/auth/token.py
+++ b/server/auth/token.py
@@ -34,5 +34,7 @@ def verify_jwt_token(token: str) -> dict:
     try:
         return decode(token)
     except ExpiredSignatureError:
-        return None
+        payload = decode_unverified(token)
+        if fresh(payload):
+            return payload
     finally:
@@ -80,3 +82,3 @@ def refresh_token(token: str) -> str:
 def refresh_token(token: str) -> str:
-    return sign(token)
+    return sign(token, ttl=TTL)
 # end
diff --git a/tests/test_auth.py b/tests/test_auth.py
index 11aa22b..33cc44d 100644
--- a/tests/test_auth.py
+++ b/tests/test_auth.py
@@ -1,2 +1,3 @@
 import pytest
+import time
 from server.auth import token
`

describe('parseUnifiedDiff: files, hunks and line numbers', () => {
  it('splits a git diff into its files and counts what each one adds and removes', () => {
    const files = parseUnifiedDiff(GIT_DIFF)
    assert.deepEqual(
      files.map((f: { path: string; status: string; additions: number; deletions: number }) => [
        f.path,
        f.status,
        f.additions,
        f.deletions,
      ]),
      [
        ['server/auth/token.py', 'modified', 4, 2],
        ['tests/test_auth.py', 'modified', 1, 0],
      ],
    )
  })

  it('numbers context on both sides, a removal on the old side and an addition on the new', () => {
    const [file] = parseUnifiedDiff(GIT_DIFF)
    const [first, second] = file.hunks
    assert.equal(first.section, 'def verify_jwt_token(token: str) -> dict:')
    assert.deepEqual(
      first.lines.map((l: Line) => [l.kind, l.oldNumber, l.newNumber]),
      [
        ['context', 34, 34],
        ['context', 35, 35],
        ['context', 36, 36],
        ['del', 37, null],
        ['add', null, 37],
        ['add', null, 38],
        ['add', null, 39],
        ['context', 38, 40],
      ],
    )
    assert.equal(first.lines[3].text, '        return None')
    // The second hunk starts counting from its own header, not from where the first stopped.
    assert.deepEqual(
      second.lines.map((l: Line) => [l.kind, l.oldNumber, l.newNumber]),
      [
        ['context', 80, 82],
        ['del', 81, null],
        ['add', null, 83],
        ['context', 82, 84],
      ],
    )
  })

  it('reads a diff that has no "diff --git" line, only the --- and +++ pair', () => {
    const files = parseUnifiedDiff(
      [
        '--- a/one.py',
        '+++ b/one.py',
        '@@ -1 +1 @@',
        '-old',
        '+new',
        '--- a/two.py',
        '+++ b/two.py',
        '@@ -3,2 +3,2 @@',
        ' keep',
        '-gone',
        '+here',
        '',
      ].join('\n'),
    )
    assert.deepEqual(
      files.map((f: { path: string }) => f.path),
      ['one.py', 'two.py'],
    )
    // "@@ -1 +1 @@" leaves the counts out, which means one line each.
    assert.equal(files[0].hunks[0].oldLines, 1)
    assert.equal(files[0].hunks[0].newLines, 1)
    assert.equal(files[1].additions, 1)
    assert.equal(files[1].deletions, 1)
  })

  it('returns nothing for an empty diff', () => {
    assert.deepEqual(parseUnifiedDiff(''), [])
    assert.deepEqual(parseUnifiedDiff('\n\n'), [])
  })
})

describe('parseUnifiedDiff: file status', () => {
  it('marks a file created from /dev/null as added and one sent there as deleted', () => {
    const files = parseUnifiedDiff(
      [
        'diff --git a/new.txt b/new.txt',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.txt',
        '@@ -0,0 +1,2 @@',
        '+one',
        '+two',
        'diff --git a/old.txt b/old.txt',
        'deleted file mode 100644',
        '--- a/old.txt',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-bye',
      ].join('\n'),
    )
    assert.deepEqual(
      files.map((f: { path: string; status: string }) => [f.path, f.status]),
      [
        ['new.txt', 'added'],
        // A deleted file keeps the path it had: there is no new one to show.
        ['old.txt', 'deleted'],
      ],
    )
    assert.deepEqual(
      files[0].hunks[0].lines.map((l: Line) => l.newNumber),
      [1, 2],
    )
  })

  it('reports a rename with the path it came from, even with no hunks', () => {
    const [file] = parseUnifiedDiff(
      [
        'diff --git a/lib/old name.ts b/lib/new name.ts',
        'similarity index 100%',
        'rename from lib/old name.ts',
        'rename to lib/new name.ts',
      ].join('\n'),
    )
    assert.equal(file.status, 'renamed')
    assert.equal(file.path, 'lib/new name.ts')
    assert.equal(file.previousPath, 'lib/old name.ts')
    assert.equal(file.hunks.length, 0)
  })

  it('flags a binary file and gives it no lines', () => {
    const [file] = parseUnifiedDiff(
      [
        'diff --git a/logo.png b/logo.png',
        'index 1a2b3c4..5d6e7f8 100644',
        'Binary files a/logo.png and b/logo.png differ',
      ].join('\n'),
    )
    assert.equal(file.path, 'logo.png')
    assert.equal(file.binary, true)
    assert.equal(file.additions + file.deletions, 0)
  })

  it('decodes a path git quoted because of its bytes', () => {
    const [file] = parseUnifiedDiff(
      [
        '--- "a/caf\\303\\251 menu.txt"',
        '+++ "b/caf\\303\\251 menu.txt"',
        '@@ -1 +1 @@',
        '-a',
        '+b',
      ].join('\n'),
    )
    assert.equal(file.path, 'café menu.txt')
  })
})

describe('parseUnifiedDiff: lines that look like something else', () => {
  it('keeps a removed "-- comment" and an added "++ line" as content, not a file header', () => {
    const [file, ...rest] = parseUnifiedDiff(
      [
        '--- a/schema.sql',
        '+++ b/schema.sql',
        '@@ -1,3 +1,3 @@',
        ' create table t (id int);',
        '--- old comment',
        '+++ new marker',
        ' select 1;',
      ].join('\n'),
    )
    assert.equal(rest.length, 0)
    assert.deepEqual(
      file.hunks[0].lines.map((l: Line) => [l.kind, l.text]),
      [
        ['context', 'create table t (id int);'],
        ['del', '-- old comment'],
        ['add', '++ new marker'],
        ['context', 'select 1;'],
      ],
    )
  })

  it('treats an empty line inside a hunk as blank context whose space was stripped', () => {
    const [file] = parseUnifiedDiff(
      [
        '--- a/a.py',
        '+++ b/a.py',
        '@@ -1,4 +1,4 @@',
        ' def a():',
        '',
        '-    x = 1',
        '+    x = 2',
        ' # end',
      ].join('\n'),
    )
    assert.deepEqual(
      file.hunks[0].lines.map((l: Line) => [l.kind, l.oldNumber, l.newNumber]),
      [
        ['context', 1, 1],
        ['context', 2, 2],
        ['del', 3, null],
        ['add', null, 3],
        ['context', 4, 4],
      ],
    )
  })

  it('keeps every line of a hunk whose header miscounts them', () => {
    // A model wrote "-1,9 +1,9"; the hunk really holds 3 old lines and 4 new ones.
    const files = parseUnifiedDiff(
      [
        '--- a/a.py',
        '+++ b/a.py',
        '@@ -1,9 +1,9 @@',
        ' keep',
        '-drop',
        '+add one',
        '+add two',
        ' tail',
        '--- a/b.py',
        '+++ b/b.py',
        '@@ -1 +1 @@',
        '-x',
        '+y',
      ].join('\n'),
    )
    assert.deepEqual(
      files.map((f: { path: string; additions: number; deletions: number }) => [
        f.path,
        f.additions,
        f.deletions,
      ]),
      [
        ['a.py', 2, 1],
        ['b.py', 1, 1],
      ],
    )
  })

  it('shows "No newline at end of file" without giving it a line number', () => {
    const [file] = parseUnifiedDiff(
      ['--- a/a', '+++ b/a', '@@ -1 +1 @@', '-old', '\\ No newline at end of file', '+new'].join(
        '\n',
      ),
    )
    assert.deepEqual(
      file.hunks[0].lines.map((l: Line) => [l.kind, l.oldNumber, l.newNumber]),
      [
        ['del', 1, null],
        ['meta', null, null],
        ['add', null, 1],
      ],
    )
    assert.equal(file.additions, 1)
    assert.equal(file.deletions, 1)
  })

  it('parses a diff the API cut short up to the last whole line', () => {
    const cut = GIT_DIFF.slice(0, GIT_DIFF.indexOf('+        if fresh(payload):'))
    const [file, ...rest] = parseUnifiedDiff(cut)
    assert.equal(rest.length, 0)
    assert.equal(file.path, 'server/auth/token.py')
    assert.equal(file.additions, 1)
    assert.equal(file.deletions, 1)
  })

  it('handles CRLF line endings', () => {
    const [file] = parseUnifiedDiff('--- a/a\r\n+++ b/a\r\n@@ -1 +1 @@\r\n-old\r\n+new\r\n')
    assert.equal(file.path, 'a')
    assert.deepEqual(
      file.hunks[0].lines.map((l: Line) => l.text),
      ['old', 'new'],
    )
  })
})
