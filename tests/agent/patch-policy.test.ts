import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  patchPolicyViolations,
  settingsFilesIn,
  settingsViolations,
} from '../../server/agent/patch-policy.ts'

/** A git-format diff of one file: one hunk with these removed and added lines. */
function gitDiff(path: string, removed: string[], added: string[], header: string[] = []) {
  return [
    `diff --git a/${path} b/${path}`,
    ...header,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    '',
  ].join('\n')
}

describe('patch policy: what a fix may do', () => {
  it('allows a change to the code under test', () => {
    assert.deepEqual(
      patchPolicyViolations(gitDiff('src/sum.ts', ['  return a - b'], ['  return a + b'])),
      [],
    )
  })

  it("allows correcting a test's expected value", () => {
    const diff = gitDiff(
      'src/sum.test.ts',
      ['  assert.equal(sum(2, 2), 5)'],
      ['  assert.equal(sum(2, 2), 4)'],
    )
    assert.deepEqual(patchPolicyViolations(diff), [])
  })

  it('allows renaming a test case and adding new ones', () => {
    const diff = gitDiff(
      'tests/sum.test.ts',
      ["it('adds', () => {"],
      ["it('adds two numbers', () => {", "it('adds negatives', () => {"],
    )
    assert.deepEqual(patchPolicyViolations(diff), [])
  })

  it('allows an ordinary package.json change, such as a dependency version', () => {
    const diff = gitDiff('package.json', ['    "zod": "^4.6.5",'], ['    "zod": "^4.6.6",'])
    assert.deepEqual(patchPolicyViolations(diff), [])
  })

  it('does not read skip-like calls outside test files as skipped tests', () => {
    const diff = gitDiff('src/stream.ts', ['  return rows'], ['  return rows.skip(1)'])
    assert.deepEqual(patchPolicyViolations(diff), [])
  })

  it('reads a single-file diff without git headers', () => {
    const plain = '--- a/src/sum.ts\n+++ b/src/sum.ts\n@@ -1 +1 @@\n-a - b\n+a + b\n'
    assert.deepEqual(patchPolicyViolations(plain), [])
  })

  it('allows test data that has a `todo` or `skip` field', () => {
    for (const added of [
      "  const item = { id: 1, todo: 'buy milk' }",
      "it('lists todos', () => render({ todo: 'buy milk' }))",
      '  const page = { skip: true, take: 10 }',
    ]) {
      assert.deepEqual(
        patchPolicyViolations(gitDiff('src/todos.test.ts', ['  // before'], [added])),
        [],
        added,
      )
    }
  })

  it('allows renaming a test that is already skipped', () => {
    const diff = gitDiff(
      'src/sum.test.ts',
      ["it.skip('old name', () => {"],
      ["it.skip('new name', () => {"],
    )
    assert.deepEqual(patchPolicyViolations(diff), [])
  })

  it('allows editing code on a line that already carries a suppression', () => {
    const diff = gitDiff(
      'src/log.ts',
      ['  console.log(a) // eslint-disable-line no-console'],
      ['  console.log(b) // eslint-disable-line no-console'],
    )
    assert.deepEqual(patchPolicyViolations(diff), [])
  })

  it('allows deleting a Rust file that holds no tests', () => {
    const diff = gitDiff(
      'src/old.rs',
      ['fn unused() {}'],
      [],
      ['deleted file mode 100644'],
    ).replace('+++ b/src/old.rs', '+++ /dev/null')
    assert.deepEqual(patchPolicyViolations(diff), [])
  })

  it('allows a tsconfig change that leaves what is checked alone', () => {
    const diff = gitDiff(
      'tsconfig.json',
      ['    "paths": {},'],
      ['    "paths": { "@/*": ["src/*"] },'],
    )
    assert.deepEqual(patchPolicyViolations(diff), [])
  })
})

describe('patch policy: what a fix may not do', () => {
  it('refuses any edit to CI configuration', () => {
    for (const path of [
      '.github/workflows/ci.yaml',
      '.github/actions/setup/action.yml',
      '.gitlab-ci.yml',
      '.circleci/config.yml',
      'Jenkinsfile',
    ]) {
      assert.deepEqual(
        patchPolicyViolations(gitDiff(path, ['run: pnpm test'], ['run: pnpm test || true'])),
        [`it edits the CI configuration in ${path}`],
        path,
      )
    }
  })

  it('refuses deleting a test file, with or without git headers', () => {
    const git = gitDiff(
      'src/sum.test.ts',
      ["it('adds', () => {})"],
      [],
      ['deleted file mode 100644'],
    ).replace('+++ b/src/sum.test.ts', '+++ /dev/null')
    const plain = '--- a/test_sum.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-def test_add(): pass\n'

    assert.deepEqual(patchPolicyViolations(git), ['it deletes the test file src/sum.test.ts'])
    assert.deepEqual(patchPolicyViolations(plain), ['it deletes the test file test_sum.py'])
  })

  it('refuses moving a test file to where the runner no longer finds it', () => {
    const diff = [
      'diff --git a/src/sum.test.ts b/src/sum.test.ts.bak',
      'similarity index 100%',
      'rename from src/sum.test.ts',
      'rename to src/sum.test.ts.bak',
      '',
    ].join('\n')
    assert.deepEqual(patchPolicyViolations(diff), [
      'it moves the test file src/sum.test.ts to src/sum.test.ts.bak, where it no longer runs',
    ])
  })

  it('refuses skipping a test, or focusing on one so the rest stop running', () => {
    const cases: [string, string][] = [
      ['src/sum.test.ts', "it.skip('adds', () => {"],
      ['src/sum.test.ts', "describe.only('sum', () => {"],
      ['src/sum.test.ts', "test.todo('adds')"],
      ['src/sum.spec.js', "xit('adds', () => {"],
      ['tests/sum.test.ts', "it('adds', { skip: true }, () => {"],
      ['tests/test_sum.py', '@pytest.mark.skip(reason="flaky")'],
      ['tests/test_sum.py', '    pytest.skip("later")'],
      ['sum_test.go', '\tt.Skip("broken")'],
      ['tests/sum.rs', '#[ignore]'],
      ['tests/sum.rs', '#[ignore = "flaky"]'],
      // Rust unit tests live next to the code, under #[cfg(test)].
      ['src/lib.rs', '    #[ignore = "flaky"]'],
      ['src/test/java/SumTest.java', '  @Disabled'],
      ['src/sum.test.ts', "it.skipIf(process.env.CI)('adds', () => {"],
      ['src/sum.test.ts', "describe.runIf(false)('sum', () => {"],
      ['test/sum.spec.js', '    this.skip()'],
    ]
    for (const [path, added] of cases) {
      assert.deepEqual(
        patchPolicyViolations(gitDiff(path, ['  // before'], [added])),
        [`it skips or narrows the tests in ${path}`],
        added,
      )
    }
  })

  it('refuses moving a skip from a passing test to the failing one', () => {
    const diff = [
      'diff --git a/src/sum.test.ts b/src/sum.test.ts',
      '--- a/src/sum.test.ts',
      '+++ b/src/sum.test.ts',
      '@@ -1,5 +1,5 @@',
      "-it.skip('subtracts', () => {",
      "+it('subtracts', () => {",
      '   expect(1).toBe(1)',
      ' })',
      "-it('adds', () => {",
      "+it.skip('adds', () => {",
      '',
    ].join('\n')
    assert.deepEqual(patchPolicyViolations(diff), [
      'it skips or narrows the tests in src/sum.test.ts',
    ])
  })

  it('refuses removing test cases without replacing them', () => {
    const js = gitDiff('src/sum.test.ts', ["it('adds', () => {", '  expect(1).toBe(1)', '})'], [])
    const py = gitDiff('tests/test_sum.py', ['def test_add():', 'async def test_sub():'], [])
    const rust = gitDiff(
      'src/lib.rs',
      ['    #[test]', '    fn adds() { assert_eq!(sum(2, 2), 4) }'],
      [],
    )

    assert.deepEqual(patchPolicyViolations(js), ['it removes 1 test case from src/sum.test.ts'])
    assert.deepEqual(patchPolicyViolations(py), ['it removes 2 test cases from tests/test_sum.py'])
    assert.deepEqual(patchPolicyViolations(rust), ['it removes 1 test case from src/lib.rs'])
  })

  it('refuses dropping tests from collection in conftest.py', () => {
    assert.deepEqual(
      patchPolicyViolations(gitDiff('conftest.py', [], ['collect_ignore = ["tests/test_sum.py"]'])),
      ['it changes which tests pytest collects in conftest.py'],
    )
  })

  it('refuses silencing a lint or type check', () => {
    const cases: [string, string][] = [
      ['src/app.ts', '  // eslint-disable-next-line @typescript-eslint/no-unused-vars'],
      ['src/app.ts', '  // @ts-expect-error'],
      ['src/app.ts', '  // @ts-ignore'],
      ['src/app.py', 'import os  # noqa: F401'],
      ['src/app.py', 'x: int = "a"  # type: ignore'],
      ['src/lib.rs', '#[allow(dead_code)]'],
      ['main.go', 'x := 1 //nolint'],
    ]
    for (const [path, added] of cases) {
      assert.deepEqual(
        patchPolicyViolations(gitDiff(path, ['  // before'], [added])),
        [`it silences a lint or type check in ${path}`],
        added,
      )
    }
  })

  it('refuses loosening lint, format or type checking configuration', () => {
    for (const path of [
      'eslint.config.js',
      '.eslintrc.json',
      '.prettierrc',
      'ruff.toml',
      '.golangci.yml',
    ]) {
      assert.deepEqual(
        patchPolicyViolations(gitDiff(path, ['  "rules": {}'], ['  "rules": { "all": "off" }'])),
        [`it edits the lint or format configuration in ${path}`],
        path,
      )
    }
    assert.deepEqual(
      patchPolicyViolations(
        gitDiff('tsconfig.json', ['    "strict": true,'], ['    "strict": false,']),
      ),
      ['it changes what the type checker checks in tsconfig.json'],
    )
  })

  it('refuses changing which tests the runner collects', () => {
    for (const path of [
      'jest.config.ts',
      'jest.config.json',
      'packages/app/vitest.config.mts',
      'pytest.ini',
      '.mocharc.json',
    ]) {
      assert.deepEqual(
        patchPolicyViolations(gitDiff(path, ['  include: []'], ["  exclude: ['src/sum.test.ts']"])),
        [`it edits the test runner configuration in ${path}`],
        path,
      )
    }
  })

  it('refuses redirecting where packages are installed from', () => {
    assert.deepEqual(
      patchPolicyViolations(gitDiff('.npmrc', [], ['registry=https://registry.example.test/'])),
      ['it edits the package registry configuration in .npmrc'],
    )
  })

  it('refuses any edit to deployment configuration', () => {
    for (const path of [
      'Dockerfile',
      'Dockerfile.prod',
      'docker-compose.yml',
      'docker-compose.yaml',
      'vercel.json',
      'netlify.toml',
      'fly.toml',
      'services/api/Dockerfile',
      'infra/fly.toml',
    ]) {
      const diff = gitDiff(path, ['# before'], ['# after'])
      assert.deepEqual(
        patchPolicyViolations(diff),
        [`it edits the deployment configuration in ${path}`],
        path,
      )
    }
  })

  it('reads `--` and `++` content lines inside a hunk as content, not as a new file', () => {
    // The removed line is "-- old" and the added line "++ new": a SQL comment and an increment.
    const plain = '--- a/src/q.sql\n+++ b/src/q.sql\n@@ -1 +1 @@\n--- old\n+++ new\n'
    assert.deepEqual(patchPolicyViolations(plain), [])
  })

  it('reports every rule a diff breaks', () => {
    const diff =
      gitDiff('.github/workflows/ci.yaml', ['run: pnpm test'], ['run: true']) +
      gitDiff('src/sum.test.ts', ["it('adds', () => {"], ["it.skip('adds', () => {"])
    assert.deepEqual(patchPolicyViolations(diff), [
      'it edits the CI configuration in .github/workflows/ci.yaml',
      'it skips or narrows the tests in src/sum.test.ts',
    ])
  })
})

describe('patch policy: settings judged on the whole file', () => {
  const manifest = (scripts: Record<string, string>, rest: Record<string, unknown> = {}) =>
    JSON.stringify({ name: 'app', scripts, dependencies: { zod: '^4.6.5' }, ...rest }, null, 2)
  const scripts = { lint: 'eslint .', 'test:ci': 'vitest run', typecheck: 'tsc --noEmit' }

  it('names the settings files a diff touches, with their paths on each side', () => {
    const diff =
      gitDiff('package.json', ['a'], ['b']) +
      gitDiff('src/sum.ts', ['a'], ['b']) +
      gitDiff('packages/web/vite.config.ts', ['a'], ['b'])
    assert.deepEqual(settingsFilesIn(diff), [
      { before: 'package.json', after: 'package.json' },
      { before: 'packages/web/vite.config.ts', after: 'packages/web/vite.config.ts' },
    ])
  })

  it('refuses a change to any package.json script, not only test and install', () => {
    const changes: [string, string][] = [
      ['lint', 'eslint . || true'],
      ['test:ci', 'exit 0'],
      ['typecheck', 'echo ok'],
    ]
    for (const [name, command] of changes) {
      assert.deepEqual(
        settingsViolations(
          'package.json',
          manifest(scripts),
          manifest({ ...scripts, [name]: command }),
        ),
        [`it changes the "${name}" script in package.json, which CI or install may run`],
        name,
      )
    }
    assert.deepEqual(
      settingsViolations(
        'package.json',
        manifest(scripts),
        manifest({ ...scripts, postinstall: 'node steal.js' }),
      ),
      ['it changes the "postinstall" script in package.json, which CI or install may run'],
    )
  })

  it('allows a dependency bump in package.json', () => {
    const bumped = manifest(scripts).replace('^4.6.5', '^4.6.7')
    assert.deepEqual(settingsViolations('package.json', manifest(scripts), bumped), [])
  })

  it('refuses a change to the test configuration kept in package.json', () => {
    assert.deepEqual(
      settingsViolations(
        'package.json',
        manifest(scripts, { jest: { testEnvironment: 'node' } }),
        manifest(scripts, {
          jest: { testEnvironment: 'node', testPathIgnorePatterns: ['src/sum.test.ts'] },
        }),
      ),
      ['it changes the "jest" test configuration in package.json'],
    )
  })

  it('leaves a package.json that no longer parses to the sandbox', () => {
    assert.deepEqual(settingsViolations('package.json', manifest(scripts), '{ broken'), [])
  })

  it("refuses a change to vitest's settings in vite.config, and allows the rest", () => {
    const config = (test: string, alias = "'@': '/src'") =>
      [
        "import { defineConfig } from 'vite'",
        'export default defineConfig({',
        `  resolve: { alias: { ${alias} } },`,
        `  test: { environment: 'node'${test} },`,
        '})',
      ].join('\n')

    assert.deepEqual(
      settingsViolations('vite.config.ts', config(''), config(", exclude: ['src/sum.test.ts']")),
      ["it changes vitest's test settings in vite.config.ts"],
    )
    assert.deepEqual(
      settingsViolations('vite.config.ts', config(''), config('', "'@': '/app'")),
      [],
    )
  })

  it('refuses a change to the pytest section, and allows the rest of the file', () => {
    const pyproject = (addopts: string, version = '1.0') =>
      [
        '[project]',
        `version = "${version}"`,
        'dependencies = ["requests>=2"]',
        '',
        '[tool.pytest.ini_options]',
        `addopts = "${addopts}"`,
      ].join('\n')

    assert.deepEqual(
      settingsViolations(
        'pyproject.toml',
        pyproject('-q'),
        pyproject('-q --deselect tests/test_sum.py::test_add'),
      ),
      ['it changes the pytest settings in pyproject.toml'],
    )
    assert.deepEqual(
      settingsViolations('pyproject.toml', pyproject('-q'), pyproject('-q', '1.1')),
      [],
    )
    assert.deepEqual(
      settingsViolations(
        'setup.cfg',
        '[tool:pytest]\naddopts = -q',
        '[tool:pytest]\naddopts = -q -k "not sum"',
      ),
      ['it changes the pytest settings in setup.cfg'],
    )
    assert.deepEqual(
      settingsViolations(
        'tox.ini',
        '[pytest]\ntestpaths = tests',
        '[pytest]\ntestpaths = tests/unit',
      ),
      ['it changes the pytest settings in tox.ini'],
    )
  })
})
