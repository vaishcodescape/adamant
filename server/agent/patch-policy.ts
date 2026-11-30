/**
 * What a candidate may not do, checked in code before it is applied. The
 * prompts already ask the model not to weaken tests or touch CI, but a request
 * is not a control: a diff that deletes the failing test, skips it, or edits
 * the workflow or script that runs it passes the sandbox and, in auto mode, is
 * merged. Those changes are for a person to make, so the gateway refuses them
 * and the model is told why. See docs/backend-architecture.md#patch-policy.
 *
 * Most rules read the diff. A few files mix settings a fix may change with
 * ones it may not (dependencies next to scripts in package.json, build options
 * next to vitest's `test` block), and the diff does not say which part a line
 * is in, so the gateway reads those whole on both sides of the apply and asks
 * `settingsViolations` about the part that matters.
 */

/** Removed lines and the added lines that replace them, in diff order. */
interface Edit {
  readonly removed: string[]
  readonly added: string[]
}

interface FileChange {
  /** The path before the change, or null for a new file. */
  from: string | null
  /** The path after the change, or null for a deleted file. */
  to: string | null
  readonly added: string[]
  readonly removed: string[]
  readonly edits: Edit[]
}

/** The pipeline that decides whether CI is green. */
const CI_CONFIG = [
  /^\.github\/workflows\//,
  /^\.github\/actions\//,
  /^\.gitlab-ci\.ya?ml$/,
  /^\.circleci\//,
  /^\.buildkite\//,
  /^\.travis\.ya?ml$/,
  /^azure-pipelines\.ya?ml$/,
  /^bitbucket-pipelines\.ya?ml$/,
  /(^|\/)Jenkinsfile$/,
]

/** Which tests run. Excluding a test here hides it as well as deleting it would. */
const TEST_RUNNER_CONFIG = [
  /(^|\/)(jest|vitest|vitest\.workspace|playwright|cypress|karma)\.config\.([cm]?[jt]s|json)$/,
  /(^|\/)\.mocharc(\.[a-z]+)?$/,
  /(^|\/)pytest\.ini$/,
]

/** What lint and format jobs check. Loosening a rule hides a failure as well as a skip. */
const LINT_CONFIG = [
  /(^|\/)(\.eslintrc(\.[a-z]+)?|eslint\.config\.[cm]?[jt]s|\.eslintignore)$/,
  /(^|\/)(\.prettierrc(\.[a-z]+)?|prettier\.config\.[cm]?[jt]s|\.prettierignore)$/,
  /(^|\/)biome\.jsonc?$/,
  /(^|\/)(\.?ruff\.toml|\.flake8|\.?pylintrc|\.?mypy\.ini)$/,
  /(^|\/)(\.golangci\.ya?ml|\.?clippy\.toml)$/,
]

/**
 * Where packages come from. Install runs with the network on, so a redirected
 * registry would fetch and run whatever it serves next to the repository's code.
 */
const REGISTRY_CONFIG = [/(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.yml|\.pypirc|pip\.conf)$/]

/** Deploy configs the sandbox cannot test. */
const DEPLOY_CONFIG = [
  /(^|\/)Dockerfile(\.[\w-]+)?$/,
  /(^|\/)docker-compose(\.[\w-]+)?\.ya?ml$/,
  /(^|\/)vercel\.json$/,
  /(^|\/)netlify\.toml$/,
  /(^|\/)fly\.toml$/,
]

const TSCONFIG = /(^|\/)[jt]sconfig(\.[\w-]+)?\.json$/

/** tsconfig settings that decide what the type checker reports, and on which files. */
const TYPE_CHECK_SETTING =
  /"(strict\w*|alwaysStrict|noImplicit\w+|noUnused\w+|noUnchecked\w+|noFallthrough\w+|noPropertyAccessFromIndexSignature|exactOptionalPropertyTypes|useUnknownInCatchVariables|skipLibCheck|skipDefaultLibCheck|noEmitOnError|checkJs|include|exclude|files)"\s*:/

const TEST_FILE = [
  /(^|\/)(__tests__|tests?|specs?)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)test_[^/]*\.py$/,
  /_test\.(py|go)$/,
  /(^|\/)conftest\.py$/,
  /(^|\/)[^/]*Tests?\.(java|kt|cs)$/,
]

/** Markers that stop a test from running, or stop every other test from running. */
const SKIP_MARKER = [
  /\b(it|test|describe|context|suite)\.(skip|only|todo|skipIf|runIf)\s*\(/,
  /\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
  // node:test options: the object right after the test's name. `{ todo: 'buy milk' }`
  // elsewhere in a test is data.
  /\b(it|test|describe|context|suite)\s*\(\s*(['"`])[^'"`]*\2\s*,\s*\{[^}]*\b(skip|todo|only)\s*:\s*(true|['"`])/,
  /\bthis\.skip\s*\(\s*\)/,
  /@pytest\.mark\.(skip|skipif|xfail)\b/,
  /\bpytest\.skip\s*\(/,
  /@unittest\.(skip|skipIf|skipUnless|expectedFailure)\b/,
  /\bt\.Skip(Now|f)?\s*\(/,
  /#\[ignore\b/,
  /@(Disabled|Ignore)\b/,
]

/** Comments that silence a linter, formatter or type checker for the code next to them. */
const SUPPRESSION = [
  /\beslint-disable\b/,
  /@ts-(ignore|expect-error|nocheck)\b/,
  /\bbiome-ignore\b/,
  /\bprettier-ignore\b/,
  /#\s*noqa\b/,
  /#\s*type:\s*ignore\b/,
  /#\s*pylint:\s*disable\b/,
  /#!?\[allow\(/,
  /\/\/\s*nolint\b/,
  /@SuppressWarnings\b/,
]

/** A line that declares one test case. `it.skip(` still declares one; the skip rule names it. */
const TEST_CASE = [
  /^\s*(it|test)(\.\w+)?\s*\(/,
  /^\s*(async\s+)?def\s+test_\w*/,
  /^\s*func\s+Test\w*\s*\(/,
  /^\s*#\[(tokio::)?test\]/,
  /^\s*@Test\b/,
]

/** conftest.py hooks that drop tests from collection. */
const PYTEST_COLLECTION_HOOK =
  /\b(collect_ignore(_glob)?|pytest_collection_modifyitems|pytest_ignore_collect)\b/

const matchesAny = (patterns: readonly RegExp[], text: string) =>
  patterns.some((pattern) => pattern.test(text))

const count = (lines: readonly string[], patterns: readonly RegExp[]) =>
  lines.filter((line) => matchesAny(patterns, line)).length

const isTestFile = (path: string) => matchesAny(TEST_FILE, path)

/**
 * Where tests can be marked or removed. Rust unit tests live in `src/` under
 * `#[cfg(test)]`, so every `.rs` file counts here; deleting one is still only
 * refused for the `#[test]` functions it takes with it.
 */
const mayHoldTests = (path: string) => isTestFile(path) || path.endsWith('.rs')

/**
 * Added lines that carry a marker the line they replace did not. Renaming
 * `it.skip('a')` to `it.skip('b')` adds no skip; moving a skip from a passing
 * test to the failing one does, which a plain count of markers would miss.
 */
function newlyMarked(file: FileChange, markers: readonly RegExp[]): string[] {
  return file.edits.flatMap(({ removed, added }) =>
    added.filter((line, index) => {
      const marker = markers.find((pattern) => pattern.test(line))
      return marker !== undefined && !marker.test(removed[index] ?? '')
    }),
  )
}

/** `a/x` or `b/x` to `x`, `/dev/null` to null. A timestamp after a tab is dropped. */
function headerPath(raw: string): string | null {
  const name = raw.split('\t')[0]?.trim() ?? ''
  return name === '/dev/null' ? null : name.replace(/^[ab]\//, '')
}

function track(files: FileChange[], from: string | null, to: string | null): FileChange {
  const file = { from, to, added: [], removed: [], edits: [] }
  files.push(file)
  return file
}

/** The files a unified diff touches, with the lines it adds and removes in each. */
function filesOf(patch: string): FileChange[] {
  const lines = patch.split('\n')
  // normalizePatch gives a multi-file diff `diff --git` lines; without them a
  // `---`/`+++` pair before a hunk starts the next file, as in `diff -u` output.
  const gitFormat = lines.some((line) => line.startsWith('diff --git '))
  const files: FileChange[] = []
  let file: FileChange | null = null
  let edit: Edit | null = null
  let inHunk = false

  for (const [index, line] of lines.entries()) {
    if (line.startsWith('diff --git ')) {
      const paths = /^diff --git a\/(.+) b\/(.+)$/.exec(line)
      file = track(files, paths?.[1] ?? null, paths?.[2] ?? null)
      inHunk = false
      edit = null
      continue
    }
    if (
      !gitFormat &&
      line.startsWith('--- ') &&
      lines[index + 1]?.startsWith('+++ ') &&
      lines[index + 2]?.startsWith('@@')
    ) {
      file = track(files, headerPath(line.slice(4)), null)
      inHunk = false
      edit = null
      continue
    }
    if (!file) continue

    if (line.startsWith('@@')) {
      inHunk = true
      edit = null
    } else if (inHunk) {
      if (line.startsWith('-')) {
        // A `-` after `+` lines starts the next replacement.
        if (!edit || edit.added.length > 0) {
          edit = { removed: [], added: [] }
          file.edits.push(edit)
        }
        edit.removed.push(line.slice(1))
        file.removed.push(line.slice(1))
      } else if (line.startsWith('+')) {
        if (!edit) {
          edit = { removed: [], added: [] }
          file.edits.push(edit)
        }
        edit.added.push(line.slice(1))
        file.added.push(line.slice(1))
      } else {
        edit = null
      }
    } else if (line.startsWith('--- ')) {
      file.from = headerPath(line.slice(4))
    } else if (line.startsWith('+++ ')) {
      file.to = headerPath(line.slice(4))
    } else if (line.startsWith('rename from ')) {
      file.from = line.slice('rename from '.length)
    } else if (line.startsWith('rename to ')) {
      file.to = line.slice('rename to '.length)
    } else if (line.startsWith('deleted file mode')) {
      file.to = null
    } else if (line.startsWith('new file mode')) {
      file.from = null
    }
  }
  return files
}

/** A dependency bump may change the manifest and its lockfile, and nothing else. */
const DEPENDENCY_REPAIR_FILE =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/

export function dependencyRepairViolations(patch: string): string[] {
  const reasons: string[] = []
  for (const file of filesOf(patch)) {
    const shown = file.to ?? file.from
    if (shown === null || !DEPENDENCY_REPAIR_FILE.test(shown)) {
      reasons.push(
        `a dependency repair may only change the manifest and lockfile, not ${shown ?? 'an unnamed file'}`,
      )
    }
  }
  return reasons
}

/** Why this diff may not be applied, one reason per rule it breaks; empty when it may. */
export function patchPolicyViolations(patch: string): string[] {
  const reasons: string[] = []
  for (const file of filesOf(patch)) {
    const paths = [file.from, file.to].filter((path): path is string => path !== null)
    const shown = file.to ?? file.from ?? '(unnamed file)'
    const touches = (patterns: readonly RegExp[]) =>
      paths.some((path) => matchesAny(patterns, path))

    if (touches(CI_CONFIG)) {
      reasons.push(`it edits the CI configuration in ${shown}`)
      continue
    }
    if (touches(TEST_RUNNER_CONFIG)) {
      reasons.push(`it edits the test runner configuration in ${shown}`)
      continue
    }
    if (touches(LINT_CONFIG)) {
      reasons.push(`it edits the lint or format configuration in ${shown}`)
      continue
    }
    if (touches(REGISTRY_CONFIG)) {
      reasons.push(`it edits the package registry configuration in ${shown}`)
      continue
    }
    if (touches(DEPLOY_CONFIG)) {
      reasons.push(`it edits the deployment configuration in ${shown}`)
      continue
    }
    if (
      touches([TSCONFIG]) &&
      [...file.added, ...file.removed].some((line) => TYPE_CHECK_SETTING.test(line))
    ) {
      reasons.push(`it changes what the type checker checks in ${shown}`)
    }
    if (file.from && isTestFile(file.from) && (!file.to || !isTestFile(file.to))) {
      reasons.push(
        file.to
          ? `it moves the test file ${file.from} to ${file.to}, where it no longer runs`
          : `it deletes the test file ${file.from}`,
      )
      continue
    }
    if (paths.some(mayHoldTests)) {
      if (newlyMarked(file, SKIP_MARKER).length > 0) {
        reasons.push(`it skips or narrows the tests in ${shown}`)
      }
      // Renaming a test is one removed and one added declaration, which is fine.
      const removedCases = count(file.removed, TEST_CASE) - count(file.added, TEST_CASE)
      if (removedCases > 0) {
        reasons.push(
          `it removes ${removedCases} test case${removedCases === 1 ? '' : 's'} from ${shown}`,
        )
      }
    }
    if (
      paths.some((path) => /(^|\/)conftest\.py$/.test(path)) &&
      [...file.added, ...file.removed].some((line) => PYTEST_COLLECTION_HOOK.test(line))
    ) {
      reasons.push(`it changes which tests pytest collects in ${shown}`)
    }
    if (newlyMarked(file, SUPPRESSION).length > 0) {
      reasons.push(`it silences a lint or type check in ${shown}`)
    }
  }
  return reasons
}

const SETTINGS_FILE =
  /(^|\/)(package\.json|vite\.config\.[cm]?[jt]s|pyproject\.toml|setup\.cfg|tox\.ini)$/

/** A file the patch touches whose settings are judged whole; see `settingsViolations`. */
export interface SettingsFile {
  /** Where it is read before the patch, or null when the patch creates it. */
  readonly before: string | null
  /** Where it is read after the patch, or null when the patch deletes it. */
  readonly after: string | null
}

export function settingsFilesIn(patch: string): SettingsFile[] {
  return filesOf(patch)
    .filter((file) =>
      [file.from, file.to].some((path) => path !== null && SETTINGS_FILE.test(path)),
    )
    .map((file) => ({ before: file.from, after: file.to }))
}

/** package.json keys that configure a test runner or a coverage gate. */
const PACKAGE_TEST_CONFIG = ['jest', 'ava', 'mocha', 'nyc', 'c8', 'vitest'] as const

/** The pytest section of each file that can hold one. */
const PYTEST_SECTION: Record<string, string> = {
  'pyproject.toml': 'tool.pytest.ini_options',
  'setup.cfg': 'tool:pytest',
  'tox.ini': 'pytest',
}

function parseObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return {}
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** The text of an INI or TOML section, header excluded, or '' when there is none. */
function section(text: string | null, name: string): string {
  if (text === null) return ''
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === `[${name}]`)
  if (start < 0) return ''
  const end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line))
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith(';'))
    .join('\n')
}

/**
 * The `test: { … }` block of a vite config, or '' when there is none. A brace
 * count that skips strings and comments; enough to compare the block before
 * and after, which is all it is used for.
 */
function viteTestBlock(text: string | null): string {
  if (text === null) return ''
  const key = /(^|[\s,{])test\s*:\s*\{/m.exec(text)
  if (!key) return ''
  const open = key.index + key[0].length - 1
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
    if (char === '/' && next === '/') {
      const end = text.indexOf('\n', index)
      index = end < 0 ? text.length : end
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2)
      index = end < 0 ? text.length : end + 1
    } else if (char === '"' || char === "'" || char === '`') {
      let close = index + 1
      while (close < text.length && text[close] !== char) close += text[close] === '\\' ? 2 : 1
      index = close
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(open, index + 1).replace(/\s+/g, ' ')
    }
  }
  return text.slice(open).replace(/\s+/g, ' ')
}

/**
 * Why changing one settings file from `before` to `after` may not be applied.
 * `path` names it in the reasons; either side is null when the file is absent.
 * A file that does not parse is left to the sandbox, which will fail on it.
 */
export function settingsViolations(
  path: string,
  before: string | null,
  after: string | null,
): string[] {
  const name = path.split('/').at(-1) ?? path
  const reasons: string[] = []

  if (name === 'package.json') {
    const old = parseObject(before)
    const now = parseObject(after)
    if (!old || !now) return []
    const oldScripts = asRecord(old.scripts)
    const newScripts = asRecord(now.scripts)
    const changed = [...new Set([...Object.keys(oldScripts), ...Object.keys(newScripts)])]
      .filter((script) => JSON.stringify(oldScripts[script]) !== JSON.stringify(newScripts[script]))
      .sort()
    if (changed.length > 0) {
      const names = changed.map((script) => `"${script}"`).join(', ')
      reasons.push(
        `it changes the ${names} script${changed.length === 1 ? '' : 's'} in ${path}, which CI or install may run`,
      )
    }
    for (const key of PACKAGE_TEST_CONFIG) {
      if (JSON.stringify(old[key]) !== JSON.stringify(now[key])) {
        reasons.push(`it changes the "${key}" test configuration in ${path}`)
      }
    }
  } else if (/^vite\.config\.[cm]?[jt]s$/.test(name)) {
    if (viteTestBlock(before) !== viteTestBlock(after)) {
      reasons.push(`it changes vitest's test settings in ${path}`)
    }
  } else {
    const pytest = PYTEST_SECTION[name]
    if (pytest !== undefined && section(before, pytest) !== section(after, pytest)) {
      reasons.push(`it changes the pytest settings in ${path}`)
    }
  }
  return reasons
}
