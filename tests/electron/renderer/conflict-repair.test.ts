import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ConflictResolution, RunStatus, RunSummary } from '@adamant/desktop-contract'
import {
  conflictHealFor,
  conflictRepairOf,
  conflictRequestFor,
} from '../../../apps/desktop/src/renderer/lib/heals/conflict-repair.ts'

const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)

const pr = {
  headSha: HEAD,
  draft: false,
  headBranch: 'feature/login',
  baseBranch: 'main',
}

function heal(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: 'run-1',
    repositoryId: 'repo-1',
    sourceSha: HEAD,
    targetBranch: 'main',
    status: 'running',
    kind: 'conflict',
    version: 1,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    ...overrides,
  }
}

function request(overrides: Partial<ConflictResolution> = {}): ConflictResolution {
  return {
    id: 'request-1',
    repositoryId: 'repo-1',
    trigger: 'manual',
    status: 'requested',
    prNumber: 12,
    sourceBranch: null,
    targetBranch: null,
    sourceSha: null,
    targetSha: null,
    reason: null,
    message: null,
    run: null,
    requestedAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    ...overrides,
  }
}

describe('finding the conflict request for a pull request', () => {
  const numbered = { ...pr, number: 12 }

  it('takes the newest request for the pull request, which the list puts first', () => {
    const newer = request({ id: 'new' })
    const older = request({ id: 'old', status: 'refused', sourceSha: HEAD })
    assert.equal(conflictRequestFor(numbered, [newer, older])?.id, 'new')
  })

  it('skips other pull requests and requests for an older head', () => {
    const elsewhere = request({ prNumber: 13 })
    const stale = request({ status: 'refused', sourceSha: OTHER })
    assert.equal(conflictRequestFor(numbered, [elsewhere, stale]), null)
  })

  it('counts a request the worker has not read yet, which has no head', () => {
    assert.equal(conflictRequestFor(numbered, [request()])?.id, 'request-1')
  })
})

describe('finding the conflict heal for a pull request', () => {
  it('matches a conflict heal on the head commit', () => {
    assert.equal(conflictHealFor(pr, [heal()])?.id, 'run-1')
  })

  it('ignores other kinds of heal on the same commit', () => {
    assert.equal(conflictHealFor(pr, [heal({ kind: 'ci' })]), null)
  })

  it('ignores a heal for an older head, so a new push starts over', () => {
    assert.equal(conflictHealFor(pr, [heal({ sourceSha: OTHER })]), null)
  })

  it('picks the newest attempt', () => {
    const older = heal({ id: 'old', createdAt: '2026-11-20T09:00:00.000Z' })
    const newer = heal({ id: 'new', createdAt: '2026-11-20T11:00:00.000Z' })
    assert.equal(conflictHealFor(pr, [older, newer])?.id, 'new')
    assert.equal(conflictHealFor(pr, [newer, older])?.id, 'new')
  })
})

describe('where a conflicting pull request stands', () => {
  const cases: ReadonlyArray<readonly [RunStatus, string, number]> = [
    ['queued', 'queued', 1],
    ['running', 'resolving', 1],
    ['publishing', 'resolving', 1],
    ['awaiting_hitl', 'review', 2],
    ['changes_requested', 'review', 2],
    ['succeeded', 'resolved', 3],
    ['failed', 'failed', 1],
    ['aborted', 'failed', 1],
    ['report_only', 'failed', 1],
  ]
  for (const [status, stage, step] of cases) {
    it(`shows a ${status} heal as ${stage}`, () => {
      const state = conflictRepairOf(pr, [heal({ status })], { automatic: true })
      assert.equal(state.stage, stage)
      assert.equal(state.step, step)
      assert.equal(state.run?.status, status)
    })
  }

  it('says changes were requested apart from a repair that is ready', () => {
    const ready = conflictRepairOf(pr, [heal({ status: 'awaiting_hitl' })], { automatic: true })
    const asked = conflictRepairOf(pr, [heal({ status: 'changes_requested' })], {
      automatic: true,
    })
    assert.notEqual(ready.label, asked.label)
  })

  it('waits for the next sync while healing is on', () => {
    const state = conflictRepairOf(pr, [], { automatic: true })
    assert.equal(state.stage, 'waiting')
    assert.equal(state.run, null)
    assert.equal(state.step, 0)
  })

  it('waits too while the settings are still loading', () => {
    assert.equal(conflictRepairOf(pr, [], undefined).stage, 'waiting')
  })

  it('says nothing will pick it up while healing is stopped', () => {
    assert.equal(conflictRepairOf(pr, [], { automatic: false }).stage, 'stopped')
  })

  it('leaves drafts and Adamant branches to a person, as the worker does', () => {
    assert.equal(conflictRepairOf({ ...pr, draft: true }, [], { automatic: true }).stage, 'manual')
    const repair = { ...pr, headBranch: 'adamant/conflict-12' }
    assert.equal(conflictRepairOf(repair, [], { automatic: true }).stage, 'manual')
  })

  it('says a person has to ask while auto-resolve is off', () => {
    const state = conflictRepairOf(
      pr,
      [],
      { automatic: true },
      { autoResolve: false, request: null },
    )
    assert.equal(state.stage, 'waiting')
    assert.match(state.detail, /Auto-resolve is off/)
  })

  it('shows a request the worker has not read yet', () => {
    const state = conflictRepairOf(
      pr,
      [],
      { automatic: true },
      { autoResolve: false, request: request() },
    )
    assert.equal(state.stage, 'queued')
    assert.equal(state.label, 'Requested')
  })

  it('shows why a request was refused, so a person can ask again', () => {
    const refused = request({ status: 'refused', message: 'GitHub is still checking.' })
    const state = conflictRepairOf(
      pr,
      [],
      { automatic: true },
      { autoResolve: true, request: refused },
    )
    assert.equal(state.stage, 'failed')
    assert.equal(state.detail, 'GitHub is still checking.')
  })

  it('prefers the heal a request queued over the request itself', () => {
    const queued = request({ status: 'queued', sourceSha: HEAD })
    const state = conflictRepairOf(
      pr,
      [heal({ status: 'running' })],
      { automatic: true },
      { autoResolve: true, request: queued },
    )
    assert.equal(state.stage, 'resolving')
  })

  it('still shows a heal that ran before healing was stopped', () => {
    const state = conflictRepairOf(pr, [heal({ status: 'awaiting_hitl' })], { automatic: false })
    assert.equal(state.stage, 'review')
  })
})
