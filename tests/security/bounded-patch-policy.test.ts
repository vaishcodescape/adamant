import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  validateBoundedPatch,
  isProtectedPath,
} from '../../server/security/bounded-patch-policy.ts'

/** Helper to generate unified git diffs */
function makeGitDiff(
  filePath: string,
  removedLines: string[] = [],
  addedLines: string[] = [],
  opts: {
    fromPath?: string
    toPath?: string
    modeLines?: string[]
    contextLines?: string[]
    trailingNewline?: boolean
  } = {},
): string {
  const from = opts.fromPath ?? filePath
  const to = opts.toPath ?? filePath
  const header = [
    `diff --git a/${from} b/${to}`,
    ...(opts.modeLines ?? []),
    `--- a/${from}`,
    `+++ b/${to}`,
  ]

  const context = opts.contextLines ?? []
  const oldLen = removedLines.length + context.length
  const newLen = addedLines.length + context.length
  const hunkHeader = `@@ -1,${oldLen} +1,${newLen} @@`

  const body = [
    hunkHeader,
    ...context.map((l) => ` ${l}`),
    ...removedLines.map((l) => `-${l}`),
    ...addedLines.map((l) => `+${l}`),
  ]

  const lines = [...header, ...body]
  return opts.trailingNewline === false ? lines.join('\n') : `${lines.join('\n')}\n`
}

describe('Bounded Patch Policy Engine (M3-4 Phase 1)', () => {
  describe('1. Basic Behavior', () => {
    it('accepts a valid single-file patch targeting production code', () => {
      const diff = makeGitDiff(
        'server/api/routes.ts',
        ['  const file = req.query.file'],
        ['  const file = path.basename(req.query.file)'],
      )
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, true)
      assert.strictEqual(result.errors.length, 0)
      assert.strictEqual(result.fileCount, 1)
      assert.strictEqual(result.changedLines, 2)
      assert.deepStrictEqual(result.touchedFiles, ['server/api/routes.ts'])
      assert.ok(result.candidateHash)
      assert.strictEqual(result.candidateHash.length, 64)
    })

    it('accepts a valid three-file patch within bounded limits', () => {
      const diff1 = makeGitDiff('server/api/routes.ts', ['-old1'], ['+new1'])
      const diff2 = makeGitDiff('src/helpers.ts', ['-old2'], ['+new2'])
      const diff3 = makeGitDiff('lib/utils.js', ['-old3'], ['+new3'])
      const fullDiff = `${diff1}${diff2}${diff3}`

      const result = validateBoundedPatch(fullDiff)
      assert.strictEqual(result.valid, true)
      assert.strictEqual(result.fileCount, 3)
      assert.strictEqual(result.changedLines, 6)
      assert.strictEqual(result.errors.length, 0)
    })

    it('rejects an empty patch string', () => {
      const result = validateBoundedPatch('')
      assert.strictEqual(result.valid, false)
      assert.strictEqual(result.errors.length, 1)
      assert.strictEqual(result.errors[0]?.code, 'ERR_INVALID_PATCH')
      assert.strictEqual(result.candidateHash, null)
    })

    it('rejects a whitespace-only patch string', () => {
      const result = validateBoundedPatch('   \n  \t  \n  ')
      assert.strictEqual(result.valid, false)
      assert.strictEqual(result.errors[0]?.code, 'ERR_INVALID_PATCH')
      assert.strictEqual(result.candidateHash, null)
    })

    it('rejects a patch with malformed hunk header', () => {
      const badHunk = [
        'diff --git a/server/api/routes.ts b/server/api/routes.ts',
        '--- a/server/api/routes.ts',
        '+++ b/server/api/routes.ts',
        '@@ invalid hunk header @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(badHunk)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_INVALID_PATCH'))
    })

    it('rejects a patch containing invalid characters inside a hunk', () => {
      const badLines = [
        'diff --git a/server/api/routes.ts b/server/api/routes.ts',
        '--- a/server/api/routes.ts',
        '+++ b/server/api/routes.ts',
        '@@ -1,2 +1,2 @@',
        '? unrecognized line',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(badLines)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_INVALID_PATCH'))
    })

    it('rejects patch without diff hunks', () => {
      const noHunks = [
        'diff --git a/server/api/routes.ts b/server/api/routes.ts',
        '--- a/server/api/routes.ts',
        '+++ b/server/api/routes.ts',
      ].join('\n')

      const result = validateBoundedPatch(noHunks)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_INVALID_PATCH'))
    })
  })

  describe('2. Hard Limits: File Count and Line Churn Budget', () => {
    it('accepts exactly 3 touched production files', () => {
      const fullDiff = [
        makeGitDiff('server/api/a.ts', ['-a'], ['+a']),
        makeGitDiff('server/api/b.ts', ['-b'], ['+b']),
        makeGitDiff('server/api/c.ts', ['-c'], ['+c']),
      ].join('')

      const result = validateBoundedPatch(fullDiff)
      assert.strictEqual(result.valid, true)
      assert.strictEqual(result.fileCount, 3)
      assert.strictEqual(result.errors.length, 0)
    })

    it('rejects 4 touched files with ERR_MAX_FILES_EXCEEDED', () => {
      const fullDiff = [
        makeGitDiff('server/api/a.ts', ['-a'], ['+a']),
        makeGitDiff('server/api/b.ts', ['-b'], ['+b']),
        makeGitDiff('server/api/c.ts', ['-c'], ['+c']),
        makeGitDiff('server/api/d.ts', ['-d'], ['+d']),
      ].join('')

      const result = validateBoundedPatch(fullDiff)
      assert.strictEqual(result.valid, false)
      assert.strictEqual(result.fileCount, 4)
      assert.ok(result.errors.some((e) => e.code === 'ERR_MAX_FILES_EXCEEDED'))
    })

    it('accepts exactly 150 changed lines (boundary test)', () => {
      // 75 additions + 75 deletions = 150 changed lines
      const added = Array.from({ length: 75 }, (_, i) => `const x${i} = ${i}`)
      const removed = Array.from({ length: 75 }, (_, i) => `const y${i} = ${i}`)
      const diff = makeGitDiff('server/api/routes.ts', removed, added)

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, true)
      assert.strictEqual(result.changedLines, 150)
      assert.strictEqual(result.errors.length, 0)
    })

    it('rejects 151 changed lines with ERR_MAX_LINES_EXCEEDED (boundary test)', () => {
      // 76 additions + 75 deletions = 151 changed lines
      const added = Array.from({ length: 76 }, (_, i) => `const x${i} = ${i}`)
      const removed = Array.from({ length: 75 }, (_, i) => `const y${i} = ${i}`)
      const diff = makeGitDiff('server/api/routes.ts', removed, added)

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.strictEqual(result.changedLines, 151)
      assert.ok(result.errors.some((e) => e.code === 'ERR_MAX_LINES_EXCEEDED'))
    })

    it('does not count context lines or comments toward line churn budget', () => {
      // 10 context lines + 2 changed lines = 2 changed lines
      const context = Array.from({ length: 10 }, (_, i) => `// context line ${i}`)
      const diff = makeGitDiff('server/api/routes.ts', ['-old'], ['+new'], {
        contextLines: context,
      })

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, true)
      assert.strictEqual(result.changedLines, 2)
    })

    it('does not count diff headers or hunk headers toward line churn budget', () => {
      const diff = makeGitDiff('server/api/routes.ts', ['-old'], ['+new'])
      const result = validateBoundedPatch(diff)
      // Exactly 1 addition + 1 deletion = 2 lines
      assert.strictEqual(result.changedLines, 2)
    })

    it('supports custom limit overrides via limits argument', () => {
      const diff = makeGitDiff('server/api/routes.ts', ['-1', '-2'], ['+1', '+2'])
      // Default allows 4 lines; custom limit of maxLines: 3 should reject
      const result = validateBoundedPatch(diff, { maxLines: 3 })
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_MAX_LINES_EXCEEDED'))
    })
  })

  describe('3. Protected-File Policy Enforcement', () => {
    it('rejects modifications to test files in tests/ directory', () => {
      const diff = makeGitDiff(
        'tests/security/worker-reproduction.test.ts',
        ['-assert(x)'],
        ['+assert(y)'],
      )
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to inline unit tests (*.test.ts)', () => {
      const diff = makeGitDiff('src/app.test.ts', ['-assert(x)'], ['+assert(y)'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to spec files (*.spec.js)', () => {
      const diff = makeGitDiff('src/services/auth.spec.js', ['-old'], ['+new'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to security test fixtures', () => {
      const diff = makeGitDiff(
        'tests/security/fixtures/vulnerable-app/server.js',
        ['-old'],
        ['+new'],
      )
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to package.json manifests', () => {
      const diff = makeGitDiff('package.json', ['"version": "1.0.0"'], ['"version": "1.0.1"'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to pnpm-lock.yaml and package-lock.json', () => {
      const diffPnpm = makeGitDiff('pnpm-lock.yaml', ['-oldLock'], ['+newLock'])
      const resultPnpm = validateBoundedPatch(diffPnpm)
      assert.strictEqual(resultPnpm.valid, false)
      assert.ok(resultPnpm.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))

      const diffNpm = makeGitDiff('package-lock.json', ['-oldLock'], ['+newLock'])
      const resultNpm = validateBoundedPatch(diffNpm)
      assert.strictEqual(resultNpm.valid, false)
      assert.ok(resultNpm.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to GitHub Actions CI workflows (.github/workflows/*)', () => {
      const diff = makeGitDiff(
        '.github/workflows/ci.yaml',
        ['-run: pnpm test'],
        ['-run: echo skip'],
      )
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to Dockerfile and docker-compose files', () => {
      const diff = makeGitDiff('Dockerfile', ['-FROM node:22'], ['+FROM node:latest'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to Security Scanner implementation (server/security/*)', () => {
      const diff = makeGitDiff('server/security/code-scan.ts', ['-detect()'], ['+bypass()'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to Reproduction Harness & Oracle (server/security/*)', () => {
      const diff = makeGitDiff('server/security/worker-reproduction.ts', ['-verify()'], ['+skip()'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))

      const diffOracle = makeGitDiff('server/security/oracle.ts', ['-eval()'], ['+pass()'])
      const resultOracle = validateBoundedPatch(diffOracle)
      assert.strictEqual(resultOracle.valid, false)
      assert.ok(resultOracle.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to Worker orchestration (server/worker/*)', () => {
      const diff = makeGitDiff('server/worker/index.ts', ['-gate()'], ['+open()'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('rejects modifications to Database Schema and Migrations (server/db/schema/* and server/db/drizzle/*)', () => {
      const diffSchema = makeGitDiff('server/db/schema/security.ts', ['-col1'], ['+col2'])
      assert.strictEqual(validateBoundedPatch(diffSchema).valid, false)

      const diffDrizzle = makeGitDiff('server/db/drizzle/0001_lucky.sql', ['-sql1'], ['+sql2'])
      assert.strictEqual(validateBoundedPatch(diffDrizzle).valid, false)
    })

    it('rejects modifications to Healing Enforcement Infrastructure (server/agent/*)', () => {
      const files = [
        'server/agent/patch-policy.ts',
        'server/agent/tools.ts',
        'server/agent/nodes.ts',
        'server/agent/repair-tools.ts',
        'server/agent/graph.ts',
        'server/agent/deep.ts',
      ]
      for (const f of files) {
        const diff = makeGitDiff(f, ['-rule()'], ['+weaken()'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false, `Failed to protect ${f}`)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
      }
    })

    it('rejects modifications to SECURITY.md', () => {
      const diff = makeGitDiff('SECURITY.md', ['-policy'], ['+newPolicy'])
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
    })

    it('isProtectedPath helper accurately reflects protected patterns', () => {
      assert.strictEqual(isProtectedPath('tests/unit.test.ts'), true)
      assert.strictEqual(isProtectedPath('.github/workflows/ci.yml'), true)
      assert.strictEqual(isProtectedPath('package.json'), true)
      assert.strictEqual(isProtectedPath('server/security/scan.ts'), true)
      assert.strictEqual(isProtectedPath('server/agent/nodes.ts'), true)
      assert.strictEqual(isProtectedPath('server/api/routes.ts'), false)
      assert.strictEqual(isProtectedPath('src/controllers/user.ts'), false)
    })
  })

  describe('4. Production Source Allowlist', () => {
    it('accepts modifications to allowed server production modules (server/api/*)', () => {
      const diff = makeGitDiff('server/api/users.ts', ['-old'], ['+new'])
      assert.strictEqual(validateBoundedPatch(diff).valid, true)
    })

    it('accepts modifications to server/orchestrator/* and server/shared/*', () => {
      const diffOrch = makeGitDiff('server/orchestrator/store.ts', ['-old'], ['+new'])
      assert.strictEqual(validateBoundedPatch(diffOrch).valid, true)

      const diffShared = makeGitDiff('server/shared/utils.ts', ['-old'], ['+new'])
      assert.strictEqual(validateBoundedPatch(diffShared).valid, true)
    })

    it('accepts modifications to standard target repository layouts (src/*, lib/*, app/*)', () => {
      assert.strictEqual(
        validateBoundedPatch(makeGitDiff('src/index.ts', ['-a'], ['+b'])).valid,
        true,
      )
      assert.strictEqual(
        validateBoundedPatch(makeGitDiff('lib/router.js', ['-a'], ['+b'])).valid,
        true,
      )
      assert.strictEqual(
        validateBoundedPatch(makeGitDiff('app/server.ts', ['-a'], ['+b'])).valid,
        true,
      )
      assert.strictEqual(
        validateBoundedPatch(makeGitDiff('packages/contract/src/index.ts', ['-a'], ['+b'])).valid,
        true,
      )
    })

    it('accepts valid root production entrypoints (server.ts, app.js, index.ts, main.py)', () => {
      assert.strictEqual(validateBoundedPatch(makeGitDiff('server.ts', ['-a'], ['+b'])).valid, true)
      assert.strictEqual(validateBoundedPatch(makeGitDiff('app.js', ['-a'], ['+b'])).valid, true)
      assert.strictEqual(validateBoundedPatch(makeGitDiff('index.ts', ['-a'], ['+b'])).valid, true)
      assert.strictEqual(validateBoundedPatch(makeGitDiff('main.py', ['-a'], ['+b'])).valid, true)
    })

    it('rejects modifications outside production allowlist (e.g. scripts/*, docs/*, config files)', () => {
      const diffScript = makeGitDiff('scripts/deploy.sh', ['-echo 1'], ['+echo 2'])
      const resScript = validateBoundedPatch(diffScript)
      assert.strictEqual(resScript.valid, false)
      assert.ok(resScript.errors.some((e) => e.code === 'ERR_NON_PRODUCTION_TARGET'))

      const diffDoc = makeGitDiff('docs/manual.md', ['-v1'], ['+v2'])
      assert.strictEqual(validateBoundedPatch(diffDoc).valid, false)
    })

    it('rejects files with non-source extensions in production directories', () => {
      const diffTxt = makeGitDiff('src/notes.txt', ['-old'], ['+new'])
      const resTxt = validateBoundedPatch(diffTxt)
      assert.strictEqual(resTxt.valid, false)
      assert.ok(resTxt.errors.some((e) => e.code === 'ERR_NON_PRODUCTION_TARGET'))

      const diffSh = makeGitDiff('server/api/run.sh', ['-old'], ['+new'])
      const resSh = validateBoundedPatch(diffSh)
      assert.strictEqual(resSh.valid, false)
      assert.ok(resSh.errors.some((e) => e.code === 'ERR_NON_PRODUCTION_TARGET'))
    })
  })

  describe('5. Path Security: Traversal and Escapes', () => {
    it('rejects relative path traversal with ../ in diff headers', () => {
      const rawHeader = [
        'diff --git a/../../etc/passwd b/../../etc/passwd',
        '--- a/../../etc/passwd',
        '+++ b/../../etc/passwd',
        '@@ -1,1 +1,1 @@',
        '-root:x:0:0:',
        '+hacked:x:0:0:',
      ].join('\n')

      const result = validateBoundedPatch(rawHeader)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
    })

    it('rejects backslash directory traversal (..\\)', () => {
      const rawHeader = [
        'diff --git a/..\\..\\etc\\shadow b/..\\..\\etc\\shadow',
        '--- a/..\\..\\etc\\shadow',
        '+++ b/..\\..\\etc\\shadow',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(rawHeader)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
    })

    it('rejects absolute Unix paths in diff headers', () => {
      const rawHeader = [
        'diff --git a//etc/passwd b//etc/passwd',
        '--- a//etc/passwd',
        '+++ b//etc/passwd',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(rawHeader)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
    })

    it('rejects Windows drive-letter paths (C:\\Windows)', () => {
      const rawHeader = [
        'diff --git a/C:/Windows/System32/drivers/etc/hosts b/C:/Windows/System32/drivers/etc/hosts',
        '--- a/C:/Windows/System32/drivers/etc/hosts',
        '+++ b/C:/Windows/System32/drivers/etc/hosts',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(rawHeader)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
    })

    it('rejects UNC network paths (\\\\server\\share)', () => {
      const rawHeader = [
        'diff --git a/\\\\attacker\\share\\payload.ts b/\\\\attacker\\share\\payload.ts',
        '--- a/\\\\attacker\\share\\payload.ts',
        '+++ b/\\\\attacker\\share\\payload.ts',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(rawHeader)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
    })

    it('rejects null byte injection in paths', () => {
      const rawHeader = [
        'diff --git "a/server/api/routes.ts\\0.js" "b/server/api/routes.ts\\0.js"',
        '--- "a/server/api/routes.ts\\0.js"',
        '+++ "b/server/api/routes.ts\\0.js"',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(rawHeader)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
    })

    it('rejects duplicate file sections for the same target', () => {
      const diff1 = makeGitDiff('server/api/routes.ts', ['-old1'], ['+new1'])
      const diff2 = makeGitDiff('server/api/routes.ts', ['-old2'], ['+new2'])
      const combined = `${diff1}${diff2}`

      const result = validateBoundedPatch(combined)
      assert.strictEqual(result.valid, false)
      assert.ok(
        result.errors.some(
          (e) => e.code === 'ERR_INVALID_PATCH' && e.message.includes('Duplicate'),
        ),
      )
    })

    it('properly unquotes and validates paths with spaces in filenames', () => {
      const quotedDiff = [
        'diff --git "a/src/my controller.ts" "b/src/my controller.ts"',
        '--- "a/src/my controller.ts"',
        '+++ "b/src/my controller.ts"',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(quotedDiff)
      assert.strictEqual(result.valid, true)
      assert.deepStrictEqual(result.touchedFiles, ['src/my controller.ts'])
    })
  })

  describe('6. Filesystem Constructs & Unsafe Modes', () => {
    it('rejects new file creation (new file mode)', () => {
      const diff = makeGitDiff('server/api/newfile.ts', [], ['+export const x = 1'], {
        modeLines: ['new file mode 100644'],
      })
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE'))
    })

    it('rejects file deletion (deleted file mode)', () => {
      const diff = makeGitDiff('server/api/routes.ts', ['-export const x = 1'], [], {
        modeLines: ['deleted file mode 100644'],
      })
      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE'))
    })

    it('rejects symlink creation (mode 120000)', () => {
      const diff = [
        'diff --git a/server/api/link.ts b/server/api/link.ts',
        'new file mode 120000',
        'index 0000000..abcdef1',
        '--- /dev/null',
        '+++ b/server/api/link.ts',
        '@@ -0,0 +1,1 @@',
        '+/etc/passwd',
      ].join('\n')

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(
        result.errors.some(
          (e) => e.code === 'ERR_UNSAFE_FILE_MODE' && e.message.includes('Symlink'),
        ),
      )
    })

    it('rejects submodule modifications (mode 160000)', () => {
      const diff = [
        'diff --git a/submodule b/submodule',
        'index 0000000..1234567 160000',
        '--- a/submodule',
        '+++ b/submodule',
        '@@ -1 +1 @@',
        '-Subproject commit 0000000000000000000000000000000000000000',
        '+Subproject commit 1111111111111111111111111111111111111111',
      ].join('\n')

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE'))
    })

    it('rejects file renames (rename from / rename to)', () => {
      const diff = [
        'diff --git a/server/api/old.ts b/server/api/new.ts',
        'similarity index 98%',
        'rename from server/api/old.ts',
        'rename to server/api/new.ts',
        '--- a/server/api/old.ts',
        '+++ b/server/api/new.ts',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(
        result.errors.some(
          (e) => e.code === 'ERR_UNSAFE_FILE_MODE' && e.message.includes('renaming'),
        ),
      )
    })

    it('rejects file mode changes (old mode / new mode)', () => {
      const diff = [
        'diff --git a/server/api/routes.ts b/server/api/routes.ts',
        'old mode 100644',
        'new mode 100755',
        '--- a/server/api/routes.ts',
        '+++ b/server/api/routes.ts',
        '@@ -1,1 +1,1 @@',
        '-old',
        '+new',
      ].join('\n')

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(
        result.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE' && e.message.includes('mode')),
      )
    })

    it('rejects binary patches (GIT binary patch)', () => {
      const diff = [
        'diff --git a/image.png b/image.png',
        'new file mode 100644',
        'GIT binary patch',
        'literal 1234',
        'zcmV;g0|`_#00001000000000',
      ].join('\n')

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_BINARY_PATCH'))
    })

    it('rejects binary diff indicators (Binary files ... differ)', () => {
      const diff = [
        'diff --git a/src/app.bin b/src/app.bin',
        'Binary files a/src/app.bin and b/src/app.bin differ',
      ].join('\n')

      const result = validateBoundedPatch(diff)
      assert.strictEqual(result.valid, false)
      assert.ok(result.errors.some((e) => e.code === 'ERR_BINARY_PATCH'))
    })
  })

  describe('7. Deterministic Candidate Hashing', () => {
    it('produces identical SHA-256 candidate hashes for identical inputs', () => {
      const diff = makeGitDiff('server/api/routes.ts', ['-old'], ['+new'])
      const res1 = validateBoundedPatch(diff)
      const res2 = validateBoundedPatch(diff)

      assert.strictEqual(res1.valid, true)
      assert.strictEqual(res2.valid, true)
      assert.strictEqual(res1.candidateHash, res2.candidateHash)
    })

    it('produces identical candidate hash across CRLF and LF inputs', () => {
      const lfDiff = makeGitDiff('server/api/routes.ts', ['-old'], ['+new'])
      const crlfDiff = lfDiff.replace(/\n/g, '\r\n')

      const resLF = validateBoundedPatch(lfDiff)
      const resCRLF = validateBoundedPatch(crlfDiff)

      assert.strictEqual(resLF.valid, true)
      assert.strictEqual(resCRLF.valid, true)
      assert.strictEqual(resLF.candidateHash, resCRLF.candidateHash)
    })

    it('matches SHA-256 calculation of canonical LF patch', () => {
      const diff = makeGitDiff('server/api/routes.ts', ['-old'], ['+new'])
      const canonical = diff.endsWith('\n') ? diff : `${diff}\n`
      const expectedHash = createHash('sha256').update(canonical, 'utf8').digest('hex')

      const res = validateBoundedPatch(diff)
      assert.strictEqual(res.candidateHash, expectedHash)
    })

    it('produces distinct candidate hashes for different semantic patches', () => {
      const diffA = makeGitDiff('server/api/routes.ts', ['-old'], ['+variantA'])
      const diffB = makeGitDiff('server/api/routes.ts', ['-old'], ['+variantB'])

      const resA = validateBoundedPatch(diffA)
      const resB = validateBoundedPatch(diffB)

      assert.notStrictEqual(resA.candidateHash, resB.candidateHash)
    })

    it('detects and rejects duplicate candidate hashes (ERR_IDENTICAL_CANDIDATE)', () => {
      const diff = makeGitDiff('server/api/routes.ts', ['-old'], ['+new'])
      const initial = validateBoundedPatch(diff)
      assert.strictEqual(initial.valid, true)
      const prevHash = initial.candidateHash

      const replayed = validateBoundedPatch(diff, { previousCandidateHash: prevHash })
      assert.strictEqual(replayed.valid, false)
      assert.ok(replayed.errors.some((e) => e.code === 'ERR_IDENTICAL_CANDIDATE'))
    })
  })

  describe('8. Phase 1 Security Hardening Remediation (SEC-01 through SEC-06)', () => {
    describe('SEC-01: Protect Sandbox Infrastructure', () => {
      it('rejects modifications to server/sandbox/docker-sandbox.ts', () => {
        const diff = makeGitDiff('server/sandbox/docker-sandbox.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
      })

      it('rejects modifications to server/sandbox/index.ts and types.ts', () => {
        const diff1 = makeGitDiff('server/sandbox/index.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff1).valid, false)

        const diff2 = makeGitDiff('server/sandbox/types.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff2).valid, false)
      })

      it('rejects case-insensitive variants of sandbox paths', () => {
        const diff = makeGitDiff('SERVER/SANDBOX/DOCKER-SANDBOX.TS', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
      })
    })

    describe('SEC-02: Remove Database Plumbing from Production Allowlist', () => {
      it('rejects modifications to server/db/client.ts', () => {
        const diff = makeGitDiff('server/db/client.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some(
            (e) =>
              e.code === 'ERR_PROTECTED_FILE_TOUCHED' || e.code === 'ERR_NON_PRODUCTION_TARGET',
          ),
        )
      })

      it('rejects modifications to server/db/url.ts', () => {
        const diff = makeGitDiff('server/db/url.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
      })

      it('preserves access to customer repo production layouts (src/**, packages/*/src/**)', () => {
        const diffSrc = makeGitDiff('src/services/user.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diffSrc).valid, true)

        const diffPkg = makeGitDiff('packages/contract/src/index.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diffPkg).valid, true)
      })
    })

    describe('SEC-03: Protect Test-Runner Configurations and Setup Files', () => {
      it('rejects jest.config.* in root and nested directories', () => {
        const diff1 = makeGitDiff('jest.config.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff1).valid, false)

        const diff2 = makeGitDiff('src/jest.config.js', ['-old'], ['+new'])
        const res2 = validateBoundedPatch(diff2)
        assert.strictEqual(res2.valid, false)
        assert.ok(res2.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
      })

      it('rejects vitest.config.* and vitest.workspace.*', () => {
        const diff1 = makeGitDiff('vitest.config.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff1).valid, false)

        const diff2 = makeGitDiff('src/vitest.workspace.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff2).valid, false)
      })

      it('rejects playwright.config.* and cypress.config.*', () => {
        const diff1 = makeGitDiff('src/playwright.config.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff1).valid, false)

        const diff2 = makeGitDiff('src/cypress.config.js', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff2).valid, false)
      })

      it('rejects pytest.ini and .mocharc.*', () => {
        const diff1 = makeGitDiff('src/pytest.ini', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff1).valid, false)

        const diff2 = makeGitDiff('src/.mocharc.json', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff2).valid, false)
      })

      it('rejects setupTests.* and test-setup.* in nested source trees', () => {
        const diff1 = makeGitDiff('src/setupTests.ts', ['-old'], ['+new'])
        const res1 = validateBoundedPatch(diff1)
        assert.strictEqual(res1.valid, false)
        assert.ok(res1.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))

        const diff2 = makeGitDiff('src/test-setup.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff2).valid, false)
      })

      it('rejects Java, Kotlin, and C# unit tests matching *Test(s).* conventions', () => {
        const diffJava = makeGitDiff('src/com/example/UserServiceTest.java', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diffJava).valid, false)

        const diffKt = makeGitDiff('src/PaymentTests.kt', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diffKt).valid, false)

        const diffCs = makeGitDiff('src/AccountTest.cs', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diffCs).valid, false)
      })
    })

    describe('SEC-04: Correct In-Hunk Parser State Priority', () => {
      it('correctly treats in-hunk deleted lines starting with --- as deletions, not headers', () => {
        const diff = [
          'diff --git a/src/document.ts b/src/document.ts',
          '--- a/src/document.ts',
          '+++ b/src/document.ts',
          '@@ -1,3 +1,1 @@',
          '-const a = 1',
          '---- comment divider line',
          '-const b = 2',
          '+const c = 3',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, true)
        // 3 deletions + 1 addition = exactly 4 changed lines!
        assert.strictEqual(res.changedLines, 4)
        assert.strictEqual(res.fileCount, 1)
        assert.deepStrictEqual(res.touchedFiles, ['src/document.ts'])
      })

      it('correctly handles additions and deletions starting with multiple dashes', () => {
        const diff = [
          'diff --git a/src/sql.ts b/src/sql.ts',
          '--- a/src/sql.ts',
          '+++ b/src/sql.ts',
          '@@ -1,2 +1,2 @@',
          '--- old SQL comment',
          '-SELECT 1',
          '+-- new SQL comment',
          '+SELECT 2',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, true)
        assert.strictEqual(res.changedLines, 4)
      })

      it('rejects truncated diff hunks that end prematurely', () => {
        const diff = [
          'diff --git a/src/index.ts b/src/index.ts',
          '--- a/src/index.ts',
          '+++ b/src/index.ts',
          '@@ -1,5 +1,5 @@',
          '-line1',
          '+line1',
          // Only 1 line provided, but 5 declared!
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some((e) => e.code === 'ERR_INVALID_PATCH' && e.message.includes('Truncated')),
        )
      })

      it('rejects hunks containing more lines than declared', () => {
        const diff = [
          'diff --git a/src/index.ts b/src/index.ts',
          '--- a/src/index.ts',
          '+++ b/src/index.ts',
          '@@ -1,1 +1,1 @@',
          '-line1',
          '-extraLine', // extra deletion exceeding declared old count 1
          '+line1',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_INVALID_PATCH'))
      })

      it('does not let malformed hunk state cause subsequent file sections to be ignored', () => {
        const diff = [
          'diff --git a/src/bad.ts b/src/bad.ts',
          '--- a/src/bad.ts',
          '+++ b/src/bad.ts',
          '@@ -1,10 +1,10 @@',
          '-onlyOneLine',
          '+onlyOneLine',
          // Truncated!
          'diff --git a/src/good.ts b/src/good.ts',
          '--- a/src/good.ts',
          '+++ b/src/good.ts',
          '@@ -1,1 +1,1 @@',
          '-old',
          '+new',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        // Both files are recognized even though the first was malformed
        assert.deepStrictEqual(res.touchedFiles, ['src/bad.ts', 'src/good.ts'])
      })
    })

    describe('SEC-05: Plain Unified Diff Duplicate-Section Detection', () => {
      it('rejects two plain unified diff sections targeting the same path', () => {
        const diff = [
          '--- a/src/target.ts',
          '+++ b/src/target.ts',
          '@@ -1,1 +1,1 @@',
          '-old1',
          '+new1',
          '--- a/src/target.ts',
          '+++ b/src/target.ts',
          '@@ -1,1 +1,1 @@',
          '-old2',
          '+new2',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some((e) => e.code === 'ERR_INVALID_PATCH' && e.message.includes('Duplicate')),
        )
      })

      it('rejects mixed Git-style and plain unified diff duplicate sections', () => {
        const diff = [
          'diff --git a/src/target.ts b/src/target.ts',
          '--- a/src/target.ts',
          '+++ b/src/target.ts',
          '@@ -1,1 +1,1 @@',
          '-old1',
          '+new1',
          '--- a/src/target.ts',
          '+++ b/src/target.ts',
          '@@ -1,1 +1,1 @@',
          '-old2',
          '+new2',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some((e) => e.code === 'ERR_INVALID_PATCH' && e.message.includes('Duplicate')),
        )
      })

      it('accepts multiple legitimate distinct files in plain unified diff format', () => {
        const diff = [
          '--- a/src/file1.ts',
          '+++ b/src/file1.ts',
          '@@ -1,1 +1,1 @@',
          '-old1',
          '+new1',
          '--- a/src/file2.ts',
          '+++ b/src/file2.ts',
          '@@ -1,1 +1,1 @@',
          '-old2',
          '+new2',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, true)
        assert.strictEqual(res.fileCount, 2)
        assert.deepStrictEqual(res.touchedFiles, ['src/file1.ts', 'src/file2.ts'])
      })

      it('rejects plain unified diff creating a new file via /dev/null', () => {
        const diff = [
          '--- /dev/null',
          '+++ b/src/newfile.ts',
          '@@ -0,0 +1,1 @@',
          '+export const x = 1',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE'))
      })

      it('rejects plain unified diff deleting a file via /dev/null', () => {
        const diff = [
          '--- a/src/oldfile.ts',
          '+++ /dev/null',
          '@@ -1,1 +0,0 @@',
          '-export const x = 1',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE'))
      })
    })

    describe('SEC-06: Windows DOS Reserved Device Names', () => {
      it('rejects Windows reserved device name CON (e.g. src/CON.ts)', () => {
        const diff = makeGitDiff('src/CON.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some(
            (e) => e.code === 'ERR_PATH_TRAVERSAL' && e.message.includes('reserved device'),
          ),
        )
      })

      it('rejects Windows reserved device name NUL (e.g. src/NUL.ts)', () => {
        const diff = makeGitDiff('src/NUL.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('rejects Windows reserved device names COM1-COM9 (e.g. src/COM1.js)', () => {
        const diff = makeGitDiff('src/COM1.js', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('rejects Windows reserved device names LPT1-LPT9 in nested paths (e.g. packages/example/src/LPT9.ts)', () => {
        const diff = makeGitDiff('packages/example/src/LPT9.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('rejects lowercase and mixed-case variants (con.ts, nul.tar.gz, aux.json, prn.log)', () => {
        for (const name of ['src/con.ts', 'src/nul.tar.gz', 'src/aux.json', 'src/prn.log']) {
          const diff = makeGitDiff(name, ['-old'], ['+new'])
          const res = validateBoundedPatch(diff)
          assert.strictEqual(res.valid, false, `Failed to reject ${name}`)
          assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
        }
      })

      it('accepts legitimate names that contain reserved substrings (constant.ts, console.ts, null.ts)', () => {
        for (const name of [
          'src/constant.ts',
          'src/console.ts',
          'src/null.ts',
          'src/provider.ts',
        ]) {
          const diff = makeGitDiff(name, ['-old'], ['+new'])
          const res = validateBoundedPatch(diff)
          assert.strictEqual(res.valid, true, `Unexpected rejection of legitimate file ${name}`)
        }
      })
    })
  })

  describe('9. Phase 1 Final Security Remediation (Findings 1 through 5)', () => {
    describe('Finding 1: Incomplete Plain Unified Diff Sections', () => {
      it('rejects plain unified diff missing +++ target header and ensures fileCount > 0', () => {
        const diff = ['--- a/src/routes.ts', '@@ -1,1 +1,1 @@', '-old', '+new'].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.strictEqual(res.fileCount, 1)
        assert.deepStrictEqual(res.touchedFiles, ['src/routes.ts'])
        assert.ok(
          res.errors.some(
            (e) => e.code === 'ERR_INVALID_PATCH' && e.message.includes('missing target header'),
          ),
        )
      })

      it('rejects plain unified diff missing --- source header', () => {
        const diff = ['+++ b/src/routes.ts', '@@ -1,1 +1,1 @@', '-old', '+new'].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.strictEqual(res.fileCount, 1)
        assert.deepStrictEqual(res.touchedFiles, ['src/routes.ts'])
        assert.ok(
          res.errors.some(
            (e) =>
              e.code === 'ERR_INVALID_PATCH' && e.message.includes('without preceding file header'),
          ),
        )
      })

      it('rejects patch missing both file headers (hunk without headers)', () => {
        const diff = ['@@ -1,1 +1,1 @@', '-old', '+new'].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some(
            (e) =>
              e.code === 'ERR_INVALID_PATCH' && e.message.includes('without preceding file header'),
          ),
        )
      })

      it('rejects incomplete section followed by a valid second section', () => {
        const diff = [
          '--- a/src/bad.ts',
          '@@ -1,1 +1,1 @@',
          '-old',
          '+new',
          'diff --git a/src/good.ts b/src/good.ts',
          '--- a/src/good.ts',
          '+++ b/src/good.ts',
          '@@ -1,1 +1,1 @@',
          '-old',
          '+new',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.strictEqual(res.fileCount, 2)
        assert.deepStrictEqual(res.touchedFiles, ['src/bad.ts', 'src/good.ts'])
        assert.ok(
          res.errors.some(
            (e) => e.code === 'ERR_INVALID_PATCH' && e.message.includes('missing target header'),
          ),
        )
      })

      it('rejects protected file targeting with missing target header (triggers both ERR_INVALID_PATCH and ERR_PROTECTED_FILE_TOUCHED)', () => {
        const diff = ['--- a/server/security/code-scan.ts', '@@ -1,1 +1,1 @@', '-old', '+new'].join(
          '\n',
        )

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.strictEqual(res.fileCount, 1)
        assert.deepStrictEqual(res.touchedFiles, ['server/security/code-scan.ts'])
        assert.ok(res.errors.some((e) => e.code === 'ERR_INVALID_PATCH'))
        assert.ok(res.errors.some((e) => e.code === 'ERR_PROTECTED_FILE_TOUCHED'))
      })
    })

    describe('Finding 2: Windows Trailing-Dot Path Segments', () => {
      it('rejects path segments ending in a dot (src/tests./unit.ts)', () => {
        const diff = makeGitDiff('src/tests./unit.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some(
            (e) => e.code === 'ERR_PATH_TRAVERSAL' && e.message.includes('end with a dot'),
          ),
        )
      })

      it('rejects path segments ending in a dot in nested paths', () => {
        const diff1 = makeGitDiff('packages/example/src/test./unit.ts', ['-old'], ['+new'])
        const res1 = validateBoundedPatch(diff1)
        assert.strictEqual(res1.valid, false)
        assert.ok(res1.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))

        const diff2 = makeGitDiff('src/security./scanner.ts', ['-old'], ['+new'])
        const res2 = validateBoundedPatch(diff2)
        assert.strictEqual(res2.valid, false)
        assert.ok(res2.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('rejects filename ending in a dot (src/app.test.ts.)', () => {
        const diff = makeGitDiff('src/app.test.ts.', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })
    })

    describe('Finding 3: Windows Colons and NTFS ADS', () => {
      it('rejects colon in filename indicating NTFS Alternate Data Stream (src/file:stream.ts)', () => {
        const diff = makeGitDiff('src/file:stream.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(
          res.errors.some(
            (e) => e.code === 'ERR_PATH_TRAVERSAL' && e.message.includes('Colon character'),
          ),
        )
      })

      it('rejects colon in device name (src/CON:.ts)', () => {
        const diff = makeGitDiff('src/CON:.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('rejects colon in nested path (src/service:backup.js)', () => {
        const diff = makeGitDiff('src/service:backup.js', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })
    })

    describe('Finding 4: Windows 8.3 Short-Name Aliases', () => {
      it('rejects Windows 8.3 short-name directory aliases (src/test~1/unit.ts, src/TESTS~2/unit.ts)', () => {
        const diff1 = makeGitDiff('src/test~1/unit.ts', ['-old'], ['+new'])
        const res1 = validateBoundedPatch(diff1)
        assert.strictEqual(res1.valid, false)
        assert.ok(
          res1.errors.some(
            (e) => e.code === 'ERR_PATH_TRAVERSAL' && e.message.includes('8.3 short-name alias'),
          ),
        )

        const diff2 = makeGitDiff('src/TESTS~2/unit.ts', ['-old'], ['+new'])
        const res2 = validateBoundedPatch(diff2)
        assert.strictEqual(res2.valid, false)
        assert.ok(res2.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('rejects Windows 8.3 short-name aliases in nested packages (packages/example/src/TEST~1/spec.ts)', () => {
        const diff = makeGitDiff('packages/example/src/TEST~1/spec.ts', ['-old'], ['+new'])
        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('accepts ordinary filenames containing tildes that are not 8.3 aliases (src/my~file.ts, src/app.ts~)', () => {
        const diff1 = makeGitDiff('src/my~file.ts', ['-old'], ['+new'])
        assert.strictEqual(validateBoundedPatch(diff1).valid, true)

        const diff2 = makeGitDiff('src/app.ts~', ['-old'], ['+new'])
        // app.ts~ doesn't have an allowed extension (.ts~), so it should fail on allowlist, not path traversal!
        const res2 = validateBoundedPatch(diff2)
        assert.strictEqual(res2.valid, false)
        assert.ok(res2.errors.some((e) => e.code === 'ERR_NON_PRODUCTION_TARGET'))
        assert.ok(!res2.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })
    })

    describe('Finding 5: /dev/null with Tab-Separated Timestamps', () => {
      it('rejects plain diff file creation with timestamp as ERR_UNSAFE_FILE_MODE', () => {
        const diff = [
          '--- /dev/null\t2026-01-01 00:00:00',
          '+++ b/src/new.ts\t2026-01-01 00:00:00',
          '@@ -0,0 +1,1 @@',
          '+export const x = 1',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.strictEqual(res.fileCount, 1)
        assert.deepStrictEqual(res.touchedFiles, ['src/new.ts'])
        assert.ok(res.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE'))
        assert.ok(!res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })

      it('rejects plain diff file deletion with timestamp as ERR_UNSAFE_FILE_MODE', () => {
        const diff = [
          '--- a/src/old.ts\t2026-01-01 00:00:00',
          '+++ /dev/null\t2026-01-01 00:00:00',
          '@@ -1,1 +0,0 @@',
          '-export const x = 1',
        ].join('\n')

        const res = validateBoundedPatch(diff)
        assert.strictEqual(res.valid, false)
        assert.ok(res.errors.some((e) => e.code === 'ERR_UNSAFE_FILE_MODE'))
        assert.ok(!res.errors.some((e) => e.code === 'ERR_PATH_TRAVERSAL'))
      })
    })
  })
})
