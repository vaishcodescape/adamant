import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider } from '../../server/agent/deps.ts'
import { compileHealGraph } from '../../server/agent/graph.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { initialState } from '../../server/worker/index.ts'
import {
  carriedPrevious,
  resumeFailure,
  withoutRepeatNotices,
} from '../../server/agent/repeated-diff.ts'

const run = {
  runId: 'run-1',
  baseSha: 'abc',
  repositoryId: 'repo-1',
  owner: 'acme',
  name: 'eval',
  defaultBranch: 'main',
  installationId: '1',
  kind: 'ci' as const,
}

describe('resumed heal feedback', () => {
  it('carries the sandbox failure when later attempts only repeated the diff', () => {
    const carried = carriedPrevious([
      {
        attemptNumber: 5,
        candidateHash: 'hash-5',
        outcome: 'failed_validation',
        patch: 'diff --git a/src/sum.ts',
        reason: 'sandbox fail\nnot ok 1 - sum adds two numbers',
      },
      {
        attemptNumber: 6,
        candidateHash: 'hash-5',
        outcome: 'generation_error',
        patch: 'diff --git a/src/sum.ts',
        reason: 'identical to rejected candidate 5',
      },
    ])
    assert.equal(carried?.attemptNumber, 6)
    assert.equal(carried?.outcome, 'failed_validation')
    assert.equal(carried?.repeatedDiff, true)
    assert.match(carried?.reason ?? '', /not ok 1 - sum adds two numbers/)
  })

  it('does not replace a different diff that failed to apply', () => {
    const carried = carriedPrevious([
      {
        attemptNumber: 5,
        candidateHash: 'hash-5',
        outcome: 'failed_validation',
        patch: 'old',
        reason: 'sandbox fail',
      },
      {
        attemptNumber: 6,
        candidateHash: 'hash-6',
        outcome: 'generation_error',
        patch: 'new',
        reason: 'The diff did not apply',
      },
    ])
    assert.equal(carried?.outcome, 'generation_error')
    assert.equal(carried?.reason, 'The diff did not apply')
  })

  it('tells a resumed heal not to submit the rejected diff again', () => {
    const state = initialState({
      ...run,
      previous: {
        attemptNumber: 6,
        patch: 'diff --git a/src/sum.ts',
        outcome: 'failed_validation',
        reason: 'sandbox fail\nnot ok 1 - sum adds two numbers',
      },
    })
    assert.equal(state.attemptNumber, 6)
    assert.equal(state.maxAttempts, 4)
    assert.match(state.lastAttemptFailure ?? '', /sandbox rejected that diff/)
    assert.match(state.lastAttemptFailure ?? '', /not ok 1 - sum adds two numbers/)
    assert.match(state.lastAttemptFailure ?? '', /Do not submit that diff again/)
    assert.doesNotMatch(state.lastAttemptFailure ?? '', /test it again/)
  })

  it('does not repair again after the rejected diff was already resubmitted', async () => {
    let repaired = 0
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: {} as GitProvider,
      sandbox: {
        runValidation: async () => {
          throw new Error('sandbox')
        },
      },
      recorder,
      repair: {
        repair: async () => {
          repaired += 1
          return { diagnosis: 'x', plan: 'y', patch: 'same diff' }
        },
      },
    })
    const state = await graph.invoke(
      initialState({
        ...run,
        previous: {
          attemptNumber: 10,
          patch: 'same diff',
          outcome: 'generation_error',
          reason: 'identical to rejected candidate 9',
          repeatedDiff: true,
        },
      }),
    )
    assert.equal(repaired, 0)
    assert.equal(state.status, 'failed')
    assert.match(state.error ?? '', /after 10 attempt/)
    assert.equal(
      recorder.audits.some((audit) => audit.eventType === 'run.gave_up'),
      true,
    )
  })

  it('keeps one repeat notice and the sandbox result', () => {
    const once = withoutRepeatNotices(
      'Candidate 5 still fails (fail):\nnot ok 1\n\nCandidate 7 repeated this diff byte for byte and was not run. Submit a different repair.',
    )
    assert.equal(once, 'Candidate 5 still fails (fail):\nnot ok 1')
    assert.match(
      resumeFailure({ attemptNumber: 6, outcome: 'generation_error', reason: null }),
      /Do not submit that diff again/,
    )
  })
})
