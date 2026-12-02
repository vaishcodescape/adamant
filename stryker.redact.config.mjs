// Mutation run for the secret redactor alone, with the tests that check redaction. The shared
// command in stryker.config.mjs does not include them, and running them for every other mutant
// would make that run hours long.
import base from './stryker.config.mjs'

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  ...base,
  commandRunner: {
    command:
      'node --experimental-strip-types --test --test-timeout=15000 tests/security/redact-contract.test.ts tests/security/e10-us07-secret-leakage.test.ts tests/agent/whitebox-orchestrator-gaps.test.ts tests/non-functional/security-fuzz.test.ts',
  },
  mutate: ['server/shared/redact.ts'],
  htmlReporter: { fileName: 'reports/mutation/redact.html' },
  jsonReporter: { fileName: 'reports/mutation/redact.json' },
}

export default config
