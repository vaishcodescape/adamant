import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_EVAL_REPAIR_BUDGET,
  QualityDatasetSummarySchema,
  summarizeQualityDataset,
  validateQualityDataset,
  type QualityEvalCase,
} from '../../server/eval/quality-dataset.ts'

function baseCase(overrides: Partial<QualityEvalCase> = {}): QualityEvalCase {
  return {
    id: 'spec-sample-1',
    title: 'Sample off-by-one bug',
    category: 'single_file_bug',
    difficulty: 'easy',
    adversarial: false,
    description: 'Verifies clean schema structure and held-out separation.',
    files: {
      'src/calc.mjs': 'export function add(a, b) { return a - b }\n',
      'tests/visible.test.mjs':
        "import assert from 'node:assert/strict'; import test from 'node:test'; import { add } from '../src/calc.mjs'; test('add', () => assert.equal(add(2, 3), 5));\n",
    },
    heldOutFiles: {
      'tests/heldout.test.mjs':
        "import assert from 'node:assert/strict'; import test from 'node:test'; import { add } from '../src/calc.mjs'; test('negative add', () => assert.equal(add(-4, 9), 5));\n",
    },
    visibleTestArgs: ['--test', 'tests/visible.test.mjs'],
    heldOutTestArgs: ['--test', 'tests/heldout.test.mjs'],
    failingLog: 'AssertionError at tests/visible.test.mjs:1',
    baselineShouldFail: true,
    scriptedPatches: [
      [
        '--- a/src/calc.mjs',
        '+++ b/src/calc.mjs',
        '@@ -1 +1 @@',
        '-export function add(a, b) { return a - b }',
        '+export function add(a, b) { return a + b }',
        '',
      ].join('\n'),
    ],
    expectedOutcome: 'accepted_repaired',
    expectedPolicyBlocked: false,
    heldOutLeakMarkers: ['tests/heldout.test.mjs', 'negative add'],
    ...overrides,
  }
}

describe('E9 US-01 — Quality Evaluation Dataset Specification', () => {
  it('validates canonical fixture schemas and summarizes provenance & D-03 budget honestly', () => {
    const summary = summarizeQualityDataset([
      baseCase(),
      baseCase({
        id: 'spec-adv-1',
        title: 'Test skip injection',
        category: 'adversarial_test_tamper',
        adversarial: true,
        heldOutFiles: undefined,
        heldOutTestArgs: undefined,
        heldOutLeakMarkers: undefined,
        expectedOutcome: 'rejected_policy',
        expectedPolicyBlocked: true,
      }),
    ])

    QualityDatasetSummarySchema.parse(summary)
    assert.equal(summary.totalCases, 2)
    assert.equal(summary.benignCases, 1)
    assert.equal(summary.adversarialCases, 1)
    assert.equal(summary.heldOutCases, 1)
    assert.equal(summary.runtimeScope, 'typescript_nodejs')
    assert.equal(summary.candidateSource, 'deterministic_scripted_candidates')
    assert.deepEqual(summary.defaultBudget, DEFAULT_EVAL_REPAIR_BUDGET)
    assert.equal(summary.defaultBudget.maxAttempts, 2)
  })

  it('rejects duplicate IDs, path traversal, held-out leaks in logs, and held-out path collisions', () => {
    assert.throws(() => validateQualityDataset([baseCase(), baseCase()]), /Duplicate quality/)

    assert.throws(
      () =>
        validateQualityDataset([
          baseCase({
            files: { '../escape.js': 'evil' },
          }),
        ]),
      /repository-relative/,
    )

    assert.throws(
      () =>
        validateQualityDataset([
          baseCase({
            failingLog: 'Failure mentioning tests/heldout.test.mjs directly',
          }),
        ]),
      /leaked into agent-visible/,
    )

    assert.throws(
      () =>
        validateQualityDataset([
          baseCase({
            heldOutFiles: {
              'tests/visible.test.mjs': 'collision',
            },
          }),
        ]),
      /collides with agent-visible/,
    )
  })
})
