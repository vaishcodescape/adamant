/**
 * What a candidate may not do, checked in code before it is applied. The
 * prompts already ask the model not to weaken tests or touch CI, but a request
 * is not a control: a diff that deletes the failing test, skips it, or edits
 * the workflow that runs it passes the sandbox and, in auto mode, is merged.
 * Those changes are for a person to make, so the gateway refuses them and the
 * model is told why. See docs/backend-architecture.md#patch-policy.
 */

interface FileChange {
  /** The path before the change, or null for a new file. */
  from: string | null
  /** The path after the change, or null for a deleted file. */
  to: string | null
  readonly added: string[]
  readonly removed: string[]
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
  /(^|\/)(jest|vitest|vitest\.workspace|playwright|cypress|karma)\.config\.[cm]?[jt]s$/,
  /(^|\/)\.mocharc(\.[a-z]+)?$/,
  /(^|\/)pytest\.ini$/,
]

/**
 * Where packages come from. Install runs with the network on, so a redirected
 * registry would fetch and run whatever it serves next to the repository's code.
 */
const REGISTRY_CONFIG = [/(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.yml|\.pypirc|pip\.conf)$/]

const TEST_FILE = [
  /(^|\/)(__tests__|tests?|specs?)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)test_[^/]*\.py$/,
  /_test\.(py|go)$/,
  /(^|\/)[^/]*Tests?\.(java|kt|cs)$/,
]

/** Markers that stop a test from running, or stop every other test from running. */
const SKIP_MARKER = [
  /\b(it|test|describe|context|suite)\.(skip|only|todo)\s*\(/,
  /\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
  /[,{]\s*(skip|todo)\s*:\s*(true|['"`])/,
  /@pytest\.mark\.(skip|skipif|xfail)\b/,
  /\bpytest\.skip\s*\(/,
  /@unittest\.(skip|skipIf|skipUnless|expectedFailure)\b/,
  /\bt\.Skip(Now|f)?\s*\(/,
  /#\[ignore\]/,
  /@(Disabled|Ignore)\b/,
]

/** A line that declares one test case. `it.skip(` still declares one; the skip rule names it. */
const TEST_CASE = [
  /^\s*(it|test)(\.\w+)?\s*\(/,
  /^\s*(async\s+)?def\s+test_\w*/,
  /^\s*func\s+Test\w*\s*\(/,
  /^\s*#\[(tokio::)?test\]/,
  /^\s*@Test\b/,
]

/** Package scripts that run at install time, with the network on, or define `npm test`. */
const PACKAGE_SCRIPT = /"(pre|post)?(install|test)"\s*:|"(prepare|prepublish)"\s*:/

const matchesAny = (patterns: readonly RegExp[], text: string) =>
  patterns.some((pattern) => pattern.test(text))

const isTestFile = (path: string) => matchesAny(TEST_FILE, path)

const count = (lines: readonly string[], patterns: readonly RegExp[]) =>
  lines.filter((line) => matchesAny(patterns, line)).length

/** `a/x` or `b/x` to `x`, `/dev/null` to null. A timestamp after a tab is dropped. */
function headerPath(raw: string): string | null {
  const name = raw.split('\t')[0]?.trim() ?? ''
  return name === '/dev/null' ? null : name.replace(/^[ab]\//, '')
}

function track(files: FileChange[], from: string | null, to: string | null): FileChange {
  const file = { from, to, added: [], removed: [] }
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
  let inHunk = false

  for (const [index, line] of lines.entries()) {
    if (line.startsWith('diff --git ')) {
      const paths = /^diff --git a\/(.+) b\/(.+)$/.exec(line)
      file = track(files, paths?.[1] ?? null, paths?.[2] ?? null)
      inHunk = false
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
      continue
    }
    if (!file) continue

    if (line.startsWith('@@')) {
      inHunk = true
    } else if (inHunk) {
      if (line.startsWith('+')) file.added.push(line.slice(1))
      else if (line.startsWith('-')) file.removed.push(line.slice(1))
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

/** Why this diff may not be applied, one reason per rule it breaks; empty when it may. */
export function patchPolicyViolations(patch: string): string[] {
  const reasons: string[] = []
  for (const file of filesOf(patch)) {
    const paths = [file.from, file.to].filter((path): path is string => path !== null)
    const shown = file.to ?? file.from ?? '(unnamed file)'

    if (paths.some((path) => matchesAny(CI_CONFIG, path))) {
      reasons.push(`it edits the CI configuration in ${shown}`)
      continue
    }
    if (paths.some((path) => matchesAny(TEST_RUNNER_CONFIG, path))) {
      reasons.push(`it edits the test runner configuration in ${shown}`)
      continue
    }
    if (paths.some((path) => matchesAny(REGISTRY_CONFIG, path))) {
      reasons.push(`it edits the package registry configuration in ${shown}`)
      continue
    }
    if (file.from && isTestFile(file.from) && (!file.to || !isTestFile(file.to))) {
      reasons.push(
        file.to
          ? `it moves the test file ${file.from} to ${file.to}, where it no longer runs`
          : `it deletes the test file ${file.from}`,
      )
      continue
    }
    if (paths.some(isTestFile)) {
      if (file.added.some((line) => matchesAny(SKIP_MARKER, line))) {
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
      paths.some((path) => /(^|\/)package\.json$/.test(path)) &&
      file.added.some((line) => PACKAGE_SCRIPT.test(line))
    ) {
      reasons.push(`it changes an install or test script in ${shown}`)
    }
  }
  return reasons
}
