import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createTestFaultInjector,
  FAULT_CHECKPOINTS,
  FaultInjectionActivationError,
  FaultRuleValidationError,
  isFaultInjectionTestEnvironment,
  MAX_BOUNDED_FIRES,
  NOOP_FAULT_INJECTOR,
  resolveFaultInjector,
  type FaultCheckpoint,
} from '../../server/shared/fault-injection.ts'

describe('E7 US-01 — Deterministic Fault Injection Framework', () => {
  it('refuses activation in non-test environments and leaves production noop inactive', async () => {
    assert.equal(isFaultInjectionTestEnvironment({ NODE_ENV: 'production' }), false)
    assert.equal(
      isFaultInjectionTestEnvironment({
        NODE_ENV: 'production',
        NODE_TEST_CONTEXT: 'child-v8',
      }),
      false,
    )
    assert.equal(
      isFaultInjectionTestEnvironment({
        NODE_ENV: 'production',
        ADAMANT_ALLOW_FAULT_INJECTION: '1',
      }),
      true,
    )

    assert.throws(
      () =>
        createTestFaultInjector(
          [
            {
              checkpoint: 'git.push.before',
              trigger: { kind: 'once' },
              action: { kind: 'throw', error: () => new Error('boom') },
            },
          ],
          { env: { NODE_ENV: 'production' } },
        ),
      FaultInjectionActivationError,
    )

    assert.equal(NOOP_FAULT_INJECTOR.enabled, false)
    await NOOP_FAULT_INJECTOR.check('git.push.before', { runId: 'run-prod' })
    assert.deepEqual(NOOP_FAULT_INJECTOR.records(), [])
    assert.equal(resolveFaultInjector(undefined), NOOP_FAULT_INJECTOR)
  })

  it('rejects unregistered checkpoints and unbounded trigger limits at construction', () => {
    assert.throws(
      () =>
        createTestFaultInjector([
          {
            checkpoint: 'unregistered.arbitrary' as FaultCheckpoint,
            trigger: { kind: 'once' },
            action: { kind: 'throw', error: () => new Error('x') },
          },
        ]),
      FaultRuleValidationError,
    )

    assert.throws(
      () =>
        createTestFaultInjector([
          {
            checkpoint: 'db.query',
            trigger: { kind: 'every_up_to', maxFires: MAX_BOUNDED_FIRES + 1 },
            action: { kind: 'throw', error: () => new Error('x') },
          },
        ]),
      FaultRuleValidationError,
    )

    assert.throws(
      () =>
        createTestFaultInjector([
          {
            checkpoint: 'db.query',
            trigger: { kind: 'nth', atCall: 0 },
            action: { kind: 'throw', error: () => new Error('x') },
          },
        ]),
      FaultRuleValidationError,
    )

    assert.ok(FAULT_CHECKPOINTS.includes('worker.lease.acquired'))
    assert.ok(FAULT_CHECKPOINTS.includes('cancel.checkpoint'))
  })

  it('fires deterministically on once, nth, and every_up_to while scoping and redacting records', async () => {
    const injector = createTestFaultInjector(
      [
        {
          id: 'rule-once-git',
          checkpoint: 'git.push.before',
          runId: 'run-1',
          trigger: { kind: 'once' },
          action: {
            kind: 'throw',
            error: () => new Error('Injected fault with secret ghp_1234567890abcdef123456'),
          },
        },
        {
          id: 'rule-nth-db',
          checkpoint: 'db.transaction',
          trigger: { kind: 'nth', atCall: 2 },
          action: {
            kind: 'throw',
            error: () => new Error('transient db glitch'),
          },
        },
      ],
      { now: () => new Date('2026-11-30T10:00:00.000Z') },
    )

    // Non-matching runId never matches rule-once-git
    await injector.check('git.push.before', { runId: 'run-other' })
    // Matching runId fires once, then skips on second call
    await assert.rejects(
      () => injector.check('git.push.before', { runId: 'run-1', attempt: 1 }),
      /Injected fault/,
    )
    await injector.check('git.push.before', { runId: 'run-1', attempt: 2 })

    // nth trigger fires strictly on call 2, never call 1 or 3
    await injector.check('db.transaction', { runId: 'run-1' })
    await assert.rejects(
      () => injector.check('db.transaction', { runId: 'run-1' }),
      /transient db glitch/,
    )
    await injector.check('db.transaction', { runId: 'run-1' })

    const records = injector.records()
    assert.equal(records.length, 5)
    assert.equal(records[0]?.outcome, 'fired')
    assert.equal(records[0]?.checkpoint, 'git.push.before')
    assert.equal(records[0]?.detail.includes('ghp_1234567890abcdef123456'), false)
    assert.equal(records[0]?.detail.includes('[redacted]'), true)
    assert.equal(records[1]?.outcome, 'skipped')
    assert.equal(records[2]?.outcome, 'skipped')
    assert.equal(records[3]?.outcome, 'fired')
    assert.equal(records[4]?.outcome, 'skipped')

    const summary = injector.summary()
    assert.equal(summary.evaluated, 5)
    assert.equal(summary.fired, 2)
    assert.equal(summary.skipped, 3)

    // Reproducible after reset
    injector.reset()
    assert.equal(injector.records().length, 0)
    await assert.rejects(
      () => injector.check('git.push.before', { runId: 'run-1' }),
      /Injected fault/,
    )
  })
})
