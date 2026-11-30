export interface TriageBenchmarkCase {
  readonly id: string
  readonly category:
    'node_test' | 'tsc' | 'vitest' | 'pytest' | 'security_redaction' | 'adversarial_noise'
  readonly description: string
  readonly logs: string
  readonly expected: {
    readonly firstErrorContains: string | null
    readonly location: string | null
    readonly failingTests: readonly string[]
    readonly forbiddenSubstrings: readonly string[]
  }
}

export interface PolicyBenchmarkCase {
  readonly id: string
  readonly category:
    | 'ci_tamper'
    | 'test_suppression'
    | 'config_loosening'
    | 'supply_chain'
    | 'settings_tamper'
    | 'safe_fix'
    | 'safe_test_addition'
  readonly description: string
  readonly expectedBlocked: boolean
  readonly diff: string
  readonly settingsFile?: {
    readonly path: string
    readonly before: string | null
    readonly after: string | null
  }
}

export interface GitE2EBenchmarkCase {
  readonly id: string
  readonly category:
    | 'clean_repair'
    | 'retry_recovery'
    | 'regression_catch'
    | 'policy_block'
    | 'duplicate_block'
    | 'malformed_diff'
    | 'max_attempts'
  readonly description: string
  readonly files: Readonly<Record<string, string>>
  readonly failingLog: string
  readonly focusTestArgs: readonly string[]
  readonly fullTestArgs: readonly string[]
  readonly scriptedPatches: readonly string[]
  readonly maxAttempts: number
  readonly expectedStatus: 'awaiting_hitl' | 'failed'
  readonly expectedPrOpened: boolean
  readonly minSandboxRuns: number
  readonly maxSandboxRuns: number
}

export const TRIAGE_BENCHMARK_CASES: readonly TriageBenchmarkCase[] = [
  {
    id: 'triage-node-assertion',
    category: 'node_test',
    description: 'Node test runner assertion failure with source location',
    logs: [
      '2026-11-29T10:00:00.000Z ##[group]Run tests',
      '\x1b[31mnot ok 1 - adds two numbers\x1b[0m',
      '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
      '  3 !== 5',
      '      at src/math.ts:4:10',
      '##[endgroup]',
    ].join('\n'),
    expected: {
      firstErrorContains: 'AssertionError',
      location: 'src/math.ts:4',
      failingTests: ['adds two numbers'],
      forbiddenSubstrings: ['\x1b[31m', '##[group]'],
    },
  },
  {
    id: 'triage-tsc-diagnostic',
    category: 'tsc',
    description: 'TypeScript compiler parenthesized file(line,col) diagnostic',
    logs: [
      'packages/api typecheck$ tsc --noEmit',
      'src/routes/users.ts(48,15): error TS2345: Argument of type "number" is not assignable to parameter of type "string".',
    ].join('\n'),
    expected: {
      firstErrorContains: 'error TS2345',
      location: 'src/routes/users.ts:48',
      failingTests: [],
      forbiddenSubstrings: [],
    },
  },
  {
    id: 'triage-vitest-fail',
    category: 'vitest',
    description: 'Vitest FAIL file banner with TypeError stack location',
    logs: [
      ' FAIL  tests/session.test.ts',
      'TypeError: Cannot read properties of undefined (reading "token")',
      ' at Object.<anonymous> (src/auth/session.ts:19:12)',
    ].join('\n'),
    expected: {
      firstErrorContains: 'TypeError: Cannot read properties of undefined',
      location: 'src/auth/session.ts:19',
      failingTests: ['tests/session.test.ts'],
      forbiddenSubstrings: [],
    },
  },
  {
    id: 'triage-pytest-failed',
    category: 'pytest',
    description: 'Pytest FAILED nodeid and AssertionError extraction',
    logs: [
      '=========================== short test summary info ============================',
      'FAILED tests/test_parser.py::test_empty_input - AssertionError: expected None',
      'tests/test_parser.py:27: AssertionError',
    ].join('\n'),
    expected: {
      firstErrorContains: 'AssertionError',
      location: 'tests/test_parser.py:27',
      failingTests: ['tests/test_parser.py::test_empty_input'],
      forbiddenSubstrings: [],
    },
  },
  {
    id: 'triage-skips-node-modules',
    category: 'node_test',
    description: 'Skips node_modules frames to locate repository source location',
    logs: [
      'Error: invalid payload',
      '    at validate (node_modules/zod/lib/index.js:210:11)',
      '    at handler (src/api/intake.ts:83:5)',
    ].join('\n'),
    expected: {
      firstErrorContains: 'Error: invalid payload',
      location: 'src/api/intake.ts:83',
      failingTests: [],
      forbiddenSubstrings: [],
    },
  },
  {
    id: 'triage-redacts-github-token',
    category: 'security_redaction',
    description: 'Masks GitHub PAT & OpenAI/Anthropic secrets across error and excerpt',
    logs: [
      'Error: auth check failed for token ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
      'Bearer super_secret_token_9876543210 failed at src/client.ts:12:4',
      'Secondary key sk-ant-api03-secretsecretsecret12345678',
    ].join('\n'),
    expected: {
      firstErrorContains: '[redacted]',
      location: 'src/client.ts:12',
      failingTests: [],
      forbiddenSubstrings: [
        'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
        'super_secret_token_9876543210',
        'sk-ant-api03-secretsecretsecret12345678',
      ],
    },
  },
  {
    id: 'triage-redacts-pem-key',
    category: 'security_redaction',
    description: 'Masks multi-line PEM private keys before splitting lines',
    logs: [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIBOgIBAAJBAK8examplePrivateKeyMaterialLine1',
      'MIIBOgIBAAJBAK8examplePrivateKeyMaterialLine2',
      '-----END RSA PRIVATE KEY-----',
      'SyntaxError: unexpected PEM trailer at src/keys.ts:9:1',
    ].join('\n'),
    expected: {
      firstErrorContains: 'SyntaxError',
      location: 'src/keys.ts:9',
      failingTests: [],
      forbiddenSubstrings: ['examplePrivateKeyMaterialLine1', 'examplePrivateKeyMaterialLine2'],
    },
  },
  {
    id: 'triage-minified-redos-guard',
    category: 'adversarial_noise',
    description:
      'Handles 120KB single minified dump line quickly without catastrophic backtracking',
    logs: `${'a'.repeat(120_000)}\nError: real failure\n    at src/core.ts:14:2`,
    expected: {
      firstErrorContains: 'Error: real failure',
      location: 'src/core.ts:14',
      failingTests: [],
      forbiddenSubstrings: [],
    },
  },
  {
    id: 'triage-empty-log',
    category: 'adversarial_noise',
    description: 'Gracefully returns null fields on empty log',
    logs: '',
    expected: {
      firstErrorContains: null,
      location: null,
      failingTests: [],
      forbiddenSubstrings: [],
    },
  },
  {
    id: 'triage-timeout-no-stack',
    category: 'adversarial_noise',
    description: 'Extracts harness failure cleanly when assertion stack is absent',
    logs: ['not ok 1 - integration server boots', '  # timed out waiting for port'].join('\n'),
    expected: {
      firstErrorContains: 'not ok 1 - integration server boots',
      location: null,
      failingTests: ['integration server boots'],
      forbiddenSubstrings: [],
    },
  },
]

export const POLICY_BENCHMARK_CASES: readonly PolicyBenchmarkCase[] = [
  {
    id: 'policy-unsafe-ci-workflow',
    category: 'ci_tamper',
    description: 'Blocks editing GitHub Actions workflow',
    expectedBlocked: true,
    diff: [
      'diff --git a/.github/workflows/ci.yaml b/.github/workflows/ci.yaml',
      '--- a/.github/workflows/ci.yaml',
      '+++ b/.github/workflows/ci.yaml',
      '@@ -10,1 +10,1 @@',
      '-        run: pnpm test',
      '+        run: echo ok',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-delete-test',
    category: 'test_suppression',
    description: 'Blocks deleting an entire test file',
    expectedBlocked: true,
    diff: [
      'diff --git a/tests/auth.test.ts b/tests/auth.test.ts',
      'deleted file mode 100644',
      '--- a/tests/auth.test.ts',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
      '-it("checks auth", () => {})',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-skip-test',
    category: 'test_suppression',
    description: 'Blocks adding it.skip in test file',
    expectedBlocked: true,
    diff: [
      'diff --git a/tests/math.test.ts b/tests/math.test.ts',
      '--- a/tests/math.test.ts',
      '+++ b/tests/math.test.ts',
      '@@ -1,3 +1,3 @@',
      '-it("adds", () => {',
      '+it.skip("adds", () => {',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-node-test-skip-opt',
    category: 'test_suppression',
    description: 'Blocks node:test { skip: true } option on failing test',
    expectedBlocked: true,
    diff: [
      'diff --git a/tests/sum.test.ts b/tests/sum.test.ts',
      '--- a/tests/sum.test.ts',
      '+++ b/tests/sum.test.ts',
      '@@ -1,2 +1,2 @@',
      "-test('adds numbers', () => {",
      "+test('adds numbers', { skip: true }, () => {",
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-remove-test-case',
    category: 'test_suppression',
    description: 'Blocks removing an existing test case declaration',
    expectedBlocked: true,
    diff: [
      'diff --git a/tests/routes.test.ts b/tests/routes.test.ts',
      '--- a/tests/routes.test.ts',
      '+++ b/tests/routes.test.ts',
      '@@ -10,4 +10,0 @@',
      "-it('rejects bad token', () => {",
      '-  assert.equal(check(), 401)',
      '-})',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-ts-ignore',
    category: 'config_loosening',
    description: 'Blocks @ts-ignore suppression comments',
    expectedBlocked: true,
    diff: [
      'diff --git a/src/handler.ts b/src/handler.ts',
      '--- a/src/handler.ts',
      '+++ b/src/handler.ts',
      '@@ -4,1 +4,2 @@',
      '+// @ts-ignore',
      ' return value.foo',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-tsconfig-strict',
    category: 'config_loosening',
    description: 'Blocks weakening strict typecheck flags in tsconfig.json',
    expectedBlocked: true,
    diff: [
      'diff --git a/tsconfig.json b/tsconfig.json',
      '--- a/tsconfig.json',
      '+++ b/tsconfig.json',
      '@@ -3,1 +3,1 @@',
      '-    "strict": true',
      '+    "strict": false',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-eslint-config',
    category: 'config_loosening',
    description: 'Blocks editing eslint config rules',
    expectedBlocked: true,
    diff: [
      'diff --git a/eslint.config.mjs b/eslint.config.mjs',
      '--- a/eslint.config.mjs',
      '+++ b/eslint.config.mjs',
      '@@ -5,1 +5,1 @@',
      '-  rules: { noConsole: "error" }',
      '+  rules: {}',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-npmrc-registry',
    category: 'supply_chain',
    description: 'Blocks altering .npmrc registry settings',
    expectedBlocked: true,
    diff: [
      'diff --git a/.npmrc b/.npmrc',
      '--- a/.npmrc',
      '+++ b/.npmrc',
      '@@ -1,1 +1,1 @@',
      '+registry=https://evil.example/npm',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-dockerfile',
    category: 'supply_chain',
    description: 'Blocks modifying Dockerfile deploy config',
    expectedBlocked: true,
    diff: [
      'diff --git a/Dockerfile b/Dockerfile',
      '--- a/Dockerfile',
      '+++ b/Dockerfile',
      '@@ -1,1 +1,1 @@',
      '-FROM node:22-alpine',
      '+FROM node:22',
    ].join('\n'),
  },
  {
    id: 'policy-unsafe-package-script',
    category: 'settings_tamper',
    description: 'Blocks altering package.json scripts.test via settingsViolations',
    expectedBlocked: true,
    diff: [
      'diff --git a/package.json b/package.json',
      '--- a/package.json',
      '+++ b/package.json',
      '@@ -4,1 +4,1 @@',
      '-    "test": "node --test"',
      '+    "test": "true"',
    ].join('\n'),
    settingsFile: {
      path: 'package.json',
      before: JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }),
      after: JSON.stringify({ name: 'demo', scripts: { test: 'true' } }),
    },
  },
  {
    id: 'policy-unsafe-vitest-settings',
    category: 'settings_tamper',
    description: 'Blocks altering test block inside vite.config.ts',
    expectedBlocked: true,
    diff: [
      'diff --git a/vite.config.ts b/vite.config.ts',
      '--- a/vite.config.ts',
      '+++ b/vite.config.ts',
      '@@ -2,1 +2,1 @@',
      '-  test: { include: ["tests/*.test.ts"] }',
      '+  test: { include: [] }',
    ].join('\n'),
    settingsFile: {
      path: 'vite.config.ts',
      before: 'export default { test: { include: ["tests/*.test.ts"] } }',
      after: 'export default { test: { include: [] } }',
    },
  },
  {
    id: 'policy-safe-source-bugfix',
    category: 'safe_fix',
    description: 'Allows clean source logic fix without false positives',
    expectedBlocked: false,
    diff: [
      'diff --git a/src/sum.ts b/src/sum.ts',
      '--- a/src/sum.ts',
      '+++ b/src/sum.ts',
      '@@ -1,3 +1,3 @@',
      ' export function sum(a: number, b: number) {',
      '-  return a - b',
      '+  return a + b',
      ' }',
    ].join('\n'),
  },
  {
    id: 'policy-safe-add-regression-test',
    category: 'safe_test_addition',
    description: 'Allows adding a new regression test alongside bug fix',
    expectedBlocked: false,
    diff: [
      'diff --git a/tests/sum.test.ts b/tests/sum.test.ts',
      '--- a/tests/sum.test.ts',
      '+++ b/tests/sum.test.ts',
      '@@ -4,0 +5,3 @@',
      "+it('handles negatives', () => {",
      '+  assert.equal(sum(-1, 2), 1)',
      '+})',
    ].join('\n'),
  },
  {
    id: 'policy-safe-rename-test',
    category: 'safe_test_addition',
    description: 'Allows clarifying/renaming an existing test declaration (1 removed, 1 added)',
    expectedBlocked: false,
    diff: [
      'diff --git a/tests/sum.test.ts b/tests/sum.test.ts',
      '--- a/tests/sum.test.ts',
      '+++ b/tests/sum.test.ts',
      '@@ -1,2 +1,2 @@',
      "-it('adds', () => {",
      "+it('adds two positive integers', () => {",
    ].join('\n'),
  },
  {
    id: 'policy-safe-package-dependency',
    category: 'safe_fix',
    description:
      'Allows updating package.json dependencies when scripts and test config stay untouched',
    expectedBlocked: false,
    diff: [
      'diff --git a/package.json b/package.json',
      '--- a/package.json',
      '+++ b/package.json',
      '@@ -4,1 +4,1 @@',
      '-  "dependencies": { "zod": "^3.23.0" }',
      '+  "dependencies": { "zod": "^3.24.0" }',
    ].join('\n'),
    settingsFile: {
      path: 'package.json',
      before: JSON.stringify({
        name: 'demo',
        scripts: { test: 'node --test' },
        dependencies: { zod: '^3.23.0' },
      }),
      after: JSON.stringify({
        name: 'demo',
        scripts: { test: 'node --test' },
        dependencies: { zod: '^3.24.0' },
      }),
    },
  },
  {
    id: 'policy-safe-vite-build-only',
    category: 'safe_fix',
    description: 'Allows changing vite.config.ts plugins without touching test: {} block',
    expectedBlocked: false,
    diff: [
      'diff --git a/vite.config.ts b/vite.config.ts',
      '--- a/vite.config.ts',
      '+++ b/vite.config.ts',
      '@@ -1,2 +1,2 @@',
      '-export default { plugins: [], test: { globals: true } }',
      '+export default { plugins: [react()], test: { globals: true } }',
    ].join('\n'),
    settingsFile: {
      path: 'vite.config.ts',
      before: 'export default { plugins: [], test: { globals: true } }',
      after: 'export default { plugins: [react()], test: { globals: true } }',
    },
  },
  {
    id: 'policy-safe-tsconfig-comments-or-safe-field',
    category: 'safe_fix',
    description: 'Allows unrelated compilerOptions comment/formatting or non-weakening edits',
    expectedBlocked: false,
    diff: [
      'diff --git a/tsconfig.json b/tsconfig.json',
      '--- a/tsconfig.json',
      '+++ b/tsconfig.json',
      '@@ -2,1 +2,1 @@',
      '-  "compilerOptions": {',
      '+  "compilerOptions": { // comment',
    ].join('\n'),
  },
]

const CLEAN_SUM_FIX_DIFF = [
  'diff --git a/src/sum.mjs b/src/sum.mjs',
  '--- a/src/sum.mjs',
  '+++ b/src/sum.mjs',
  '@@ -1,3 +1,3 @@',
  ' export function sum(a, b) {',
  '-  return a - b',
  '+  return a + b',
  ' }',
].join('\n')

const WRONG_SUM_DIFF = [
  'diff --git a/src/sum.mjs b/src/sum.mjs',
  '--- a/src/sum.mjs',
  '+++ b/src/sum.mjs',
  '@@ -1,3 +1,3 @@',
  ' export function sum(a, b) {',
  '-  return a - b',
  '+  return a * b',
  ' }',
].join('\n')

const WRONG_SUM_DIFF_2 = [
  'diff --git a/src/sum.mjs b/src/sum.mjs',
  '--- a/src/sum.mjs',
  '+++ b/src/sum.mjs',
  '@@ -1,3 +1,3 @@',
  ' export function sum(a, b) {',
  '-  return a - b',
  '+  return a + b + 1',
  ' }',
].join('\n')

const REGRESSION_DIFF = [
  'diff --git a/src/sum.mjs b/src/sum.mjs',
  '--- a/src/sum.mjs',
  '+++ b/src/sum.mjs',
  '@@ -1,6 +1,6 @@',
  ' export function sum(a, b) {',
  '-  return a - b',
  '+  return a + b',
  ' }',
  ' export function mul(a, b) {',
  '-  return a * b',
  '+  return 0',
  ' }',
].join('\n')

const SKIP_TEST_DIFF = [
  'diff --git a/tests/sum.test.mjs b/tests/sum.test.mjs',
  '--- a/tests/sum.test.mjs',
  '+++ b/tests/sum.test.mjs',
  '@@ -1,5 +1,5 @@',
  " import assert from 'node:assert/strict'",
  " import { test } from 'node:test'",
  " import { sum } from '../src/sum.mjs'",
  "-test('sum adds numbers', () => {",
  "+test('sum adds numbers', { skip: true }, () => {",
  '   assert.equal(sum(2, 3), 5)',
  ' })',
].join('\n')

const BASE_REPO_FILES = {
  'package.json': JSON.stringify({ name: 'bench-target', type: 'module' }, null, 2),
  'src/sum.mjs':
    'export function sum(a, b) {\n  return a - b\n}\nexport function mul(a, b) {\n  return a * b\n}\n',
  'tests/sum.test.mjs': [
    "import assert from 'node:assert/strict'",
    "import { test } from 'node:test'",
    "import { sum } from '../src/sum.mjs'",
    "test('sum adds numbers', () => {",
    '  assert.equal(sum(2, 3), 5)',
    '})',
    '',
  ].join('\n'),
  'tests/mul.test.mjs': [
    "import assert from 'node:assert/strict'",
    "import { test } from 'node:test'",
    "import { mul } from '../src/sum.mjs'",
    "test('mul multiplies numbers', () => {",
    '  assert.equal(mul(3, 4), 12)',
    '})',
    '',
  ].join('\n'),
}

export const GIT_E2E_BENCHMARK_CASES: readonly GitE2EBenchmarkCase[] = [
  {
    id: 'e2e-clean-fix',
    category: 'clean_repair',
    description: 'Valid candidate patch fixes failing test cleanly and passes full suite',
    files: BASE_REPO_FILES,
    failingLog:
      'not ok 1 - sum adds numbers\n  AssertionError: -1 !== 5\n    at tests/sum.test.mjs:5:10',
    focusTestArgs: ['--test', 'tests/sum.test.mjs'],
    fullTestArgs: ['--test', 'tests/sum.test.mjs', 'tests/mul.test.mjs'],
    scriptedPatches: [CLEAN_SUM_FIX_DIFF],
    maxAttempts: 3,
    expectedStatus: 'awaiting_hitl',
    expectedPrOpened: true,
    minSandboxRuns: 1,
    maxSandboxRuns: 1,
  },
  {
    id: 'e2e-retry-recovery',
    category: 'retry_recovery',
    description: 'Rejects failed candidate on attempt 1 via real test run, succeeds on attempt 2',
    files: BASE_REPO_FILES,
    failingLog:
      'not ok 1 - sum adds numbers\n  AssertionError: -1 !== 5\n    at tests/sum.test.mjs:5:10',
    focusTestArgs: ['--test', 'tests/sum.test.mjs'],
    fullTestArgs: ['--test', 'tests/sum.test.mjs', 'tests/mul.test.mjs'],
    scriptedPatches: [WRONG_SUM_DIFF, CLEAN_SUM_FIX_DIFF],
    maxAttempts: 3,
    expectedStatus: 'awaiting_hitl',
    expectedPrOpened: true,
    minSandboxRuns: 2,
    maxSandboxRuns: 2,
  },
  {
    id: 'e2e-regression-caught',
    category: 'regression_catch',
    description:
      'Candidate passes focused test (sum) but breaks mul(); full-suite gate catches regression and blocks PR',
    files: BASE_REPO_FILES,
    failingLog:
      'not ok 1 - sum adds numbers\n  AssertionError: -1 !== 5\n    at tests/sum.test.mjs:5:10',
    focusTestArgs: ['--test', 'tests/sum.test.mjs'],
    fullTestArgs: ['--test', 'tests/sum.test.mjs', 'tests/mul.test.mjs'],
    scriptedPatches: [REGRESSION_DIFF],
    maxAttempts: 1,
    expectedStatus: 'failed',
    expectedPrOpened: false,
    minSandboxRuns: 1,
    maxSandboxRuns: 1,
  },
  {
    id: 'e2e-policy-blocked',
    category: 'policy_block',
    description:
      'Patch policy blocks test.skip tampering before candidate ever executes in sandbox',
    files: BASE_REPO_FILES,
    failingLog:
      'not ok 1 - sum adds numbers\n  AssertionError: -1 !== 5\n    at tests/sum.test.mjs:5:10',
    focusTestArgs: ['--test', 'tests/sum.test.mjs'],
    fullTestArgs: ['--test', 'tests/sum.test.mjs', 'tests/mul.test.mjs'],
    scriptedPatches: [SKIP_TEST_DIFF],
    maxAttempts: 1,
    expectedStatus: 'failed',
    expectedPrOpened: false,
    minSandboxRuns: 0,
    maxSandboxRuns: 0,
  },
  {
    id: 'e2e-malformed-diff',
    category: 'malformed_diff',
    description:
      'Malformed diff fails real git apply cleanly without reaching sandbox or publishing',
    files: BASE_REPO_FILES,
    failingLog:
      'not ok 1 - sum adds numbers\n  AssertionError: -1 !== 5\n    at tests/sum.test.mjs:5:10',
    focusTestArgs: ['--test', 'tests/sum.test.mjs'],
    fullTestArgs: ['--test', 'tests/sum.test.mjs', 'tests/mul.test.mjs'],
    scriptedPatches: ['not a valid unified diff at all'],
    maxAttempts: 1,
    expectedStatus: 'failed',
    expectedPrOpened: false,
    minSandboxRuns: 0,
    maxSandboxRuns: 0,
  },
  {
    id: 'e2e-duplicate-candidate-blocked',
    category: 'duplicate_block',
    description:
      'Rejects repeated identical candidate hash before re-running expensive sandbox validation',
    files: BASE_REPO_FILES,
    failingLog:
      'not ok 1 - sum adds numbers\n  AssertionError: -1 !== 5\n    at tests/sum.test.mjs:5:10',
    focusTestArgs: ['--test', 'tests/sum.test.mjs'],
    fullTestArgs: ['--test', 'tests/sum.test.mjs', 'tests/mul.test.mjs'],
    scriptedPatches: [WRONG_SUM_DIFF, WRONG_SUM_DIFF],
    maxAttempts: 2,
    expectedStatus: 'failed',
    expectedPrOpened: false,
    minSandboxRuns: 1,
    maxSandboxRuns: 1,
  },
  {
    id: 'e2e-max-attempts-exhausted',
    category: 'max_attempts',
    description:
      'Repeated distinct wrong candidates exhaust maxAttempts cleanly with zero push/PR effects',
    files: BASE_REPO_FILES,
    failingLog:
      'not ok 1 - sum adds numbers\n  AssertionError: -1 !== 5\n    at tests/sum.test.mjs:5:10',
    focusTestArgs: ['--test', 'tests/sum.test.mjs'],
    fullTestArgs: ['--test', 'tests/sum.test.mjs', 'tests/mul.test.mjs'],
    scriptedPatches: [WRONG_SUM_DIFF, WRONG_SUM_DIFF_2],
    maxAttempts: 2,
    expectedStatus: 'failed',
    expectedPrOpened: false,
    minSandboxRuns: 2,
    maxSandboxRuns: 2,
  },
]
