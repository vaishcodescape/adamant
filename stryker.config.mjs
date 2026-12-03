/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  packageManager: 'pnpm',
  testRunner: 'command',
  commandRunner: {
    command:
      'node --experimental-strip-types --test --test-timeout=15000 tests/api/auth.test.ts tests/agent/whitebox-orchestrator-gaps.test.ts tests/electron/request-guard.test.ts tests/api/rate-limit.test.ts',
  },
  // typescript-checker scans all 1,500+ repo files in worker init; direct commandRunner keeps local loops fast
  checkers: [],
  concurrency: 4,
  mutate: [
    'server/api/middleware/auth.ts',
    'server/orchestrator/workspace-edit-policy.ts',
    'server/shared/redact.ts',
    'apps/desktop/src/main/request-guard.mts',
    'server/api/middleware/rateLimit.ts',
    // Not here: packages/contract/src/errors.ts. Its tests import it as `@adamant/contract`, which
    // resolves outside Stryker's sandbox copy, so no mutant of it would ever run.
    // redact.ts is also run alone, with the redaction tests: `pnpm test:mutate:redact`.
    // Further targets (run on demand with `-m <path>`):
    // 'server/security/osv.ts',
    // 'server/api/webhooks/github.ts',
    // 'server/security/bounded-patch-policy.ts',
    // 'server/security/oracle.ts',
    // 'apps/desktop/src/main/harden.mts',
  ],
  coverageAnalysis: 'off',
  reporters: ['progress', 'clear-text', 'html', 'json'],
  htmlReporter: {
    fileName: 'reports/mutation/mutation.html',
  },
  jsonReporter: {
    fileName: 'reports/mutation/mutation.json',
  },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  timeoutMS: 15000,
  thresholds: {
    high: 90,
    low: 80,
    break: 75,
  },
}

export default config
