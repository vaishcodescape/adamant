import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  deployJourneyOf,
  visibleHealKind,
} from '../../../apps/desktop/src/renderer/lib/heals/deploy-journey.ts'

let id = 0
function event(eventType: string, payload: Record<string, unknown> = {}, minute = id) {
  id += 1
  return {
    id: `e${String(id)}`,
    runId: 'r1',
    eventType,
    payload,
    actorUserId: null,
    createdAt: `2026-11-19T10:${String(minute).padStart(2, '0')}:00.000Z`,
  }
}

const RETRIEVED = event('run.retrieved', {
  kind: 'cd',
  environment: 'production',
  workflowName: 'Deploy',
  workflowPath: '.github/workflows/deploy.yml',
})
const OPENED = event('run.pr_opened', {
  prNumber: 42,
  prUrl: 'https://github.com/acme/app/pull/42',
})
const REVIEW = event('run.awaiting_review', {
  prNumber: 42,
  prUrl: 'https://github.com/acme/app/pull/42',
  reason: 'cd_deploy_review',
})
const MERGED = event('run.merged', { prNumber: 42 })

function detail(
  status: string,
  events: ReadonlyArray<ReturnType<typeof event>>,
  extra: Record<string, unknown> = {},
) {
  return {
    run: {
      id: 'r1',
      repositoryId: 'repo',
      sourceSha: 'a1b2c3d4e5f6a7b8c9d0',
      targetBranch: 'main',
      status: status as 'running',
      kind: 'cd' as const,
      version: 1,
      createdAt: '2026-11-19T10:00:00.000Z',
      updatedAt: '2026-11-19T10:00:00.000Z',
      ...extra,
    },
    auditEvents: [...events],
    prPublication: null,
  }
}

function states(journey: ReturnType<typeof deployJourneyOf>) {
  return journey?.steps.map((step) => `${step.key}:${step.state}`)
}

describe('deployJourneyOf', () => {
  it('is null for any heal that is not CD', () => {
    const ci = detail('running', [])
    assert.equal(deployJourneyOf({ ...ci, run: { ...ci.run, kind: 'ci' } }), null)
    // A run from before kinds were recorded has no `kind` at all.
    const untyped: Omit<typeof ci.run, 'kind'> & { kind?: never } = {
      id: ci.run.id,
      repositoryId: ci.run.repositoryId,
      sourceSha: ci.run.sourceSha,
      targetBranch: ci.run.targetBranch,
      status: ci.run.status,
      version: ci.run.version,
      createdAt: ci.run.createdAt,
      updatedAt: ci.run.updatedAt,
    }
    assert.equal(deployJourneyOf({ ...ci, run: untyped }), null)
  })

  it('reads the environment and workflow from run.retrieved', () => {
    const journey = deployJourneyOf(detail('running', [RETRIEVED]))
    assert.equal(journey?.environment, 'production')
    assert.deepEqual(journey?.workflow, { name: 'Deploy', path: '.github/workflows/deploy.yml' })
    assert.equal(journey?.steps[0]?.detail, 'Deploy failed at a1b2c3d')
  })

  it('shows the fix being written while the heal runs', () => {
    const journey = deployJourneyOf(detail('running', [RETRIEVED]))
    assert.equal(journey?.outcome, 'fixing')
    assert.deepEqual(states(journey), [
      'broke:failed',
      'fix:running',
      'review:waiting',
      'deploy:waiting',
    ])
  })

  it('waits on the person once the pull request is open, since CD never merges itself', () => {
    const journey = deployJourneyOf(detail('awaiting_hitl', [RETRIEVED, OPENED, REVIEW]))
    assert.equal(journey?.outcome, 'needs-review')
    assert.deepEqual(states(journey), [
      'broke:failed',
      'fix:done',
      'review:review',
      'deploy:waiting',
    ])
    assert.equal(journey?.steps[1]?.detail, 'Pull request #42 opened')
    assert.equal(journey?.steps[1]?.url, 'https://github.com/acme/app/pull/42')
  })

  it('waits for the next deploy run after the merge', () => {
    const journey = deployJourneyOf(detail('succeeded', [RETRIEVED, OPENED, REVIEW, MERGED]))
    assert.equal(journey?.outcome, 'awaiting-deploy')
    assert.equal(journey?.steps[3]?.state, 'running')
    assert.equal(journey?.steps[3]?.detail, 'Waiting for the next run of Deploy')
  })

  it('counts a merge by a person, in the app or on GitHub, as merged', () => {
    for (const merge of ['pull_request.merged', 'run.succeeded']) {
      const journey = deployJourneyOf(
        detail('succeeded', [RETRIEVED, OPENED, REVIEW, event(merge, { prNumber: 42 })]),
      )
      assert.equal(journey?.outcome, 'awaiting-deploy', merge)
      assert.equal(journey?.steps[2]?.state, 'done', merge)
      assert.equal(journey?.steps[3]?.state, 'running', merge)
    }
  })

  it('reports a recovered deploy with the run link', () => {
    const recovered = event('run.deploy_recovered', {
      workflowName: 'Deploy',
      htmlUrl: 'https://github.com/acme/app/actions/runs/9',
    })
    const journey = deployJourneyOf(
      detail('succeeded', [RETRIEVED, OPENED, REVIEW, MERGED, recovered]),
    )
    assert.equal(journey?.outcome, 'recovered')
    assert.equal(journey?.steps[3]?.state, 'done')
    assert.equal(journey?.steps[3]?.url, 'https://github.com/acme/app/actions/runs/9')
  })

  it('reports a deploy that failed again, newest deploy event winning', () => {
    const recovered = event('run.deploy_recovered', { workflowName: 'Deploy' })
    const failed = event('run.deploy_failed', {
      error: 'Deploy workflow failed after PR merged',
      htmlUrl: 'https://github.com/acme/app/actions/runs/10',
    })
    const journey = deployJourneyOf(
      detail('succeeded', [RETRIEVED, OPENED, MERGED, recovered, failed]),
    )
    assert.equal(journey?.outcome, 'still-failing')
    assert.equal(journey?.steps[3]?.state, 'failed')
    assert.equal(journey?.steps[3]?.detail, 'Deploy workflow failed after PR merged')
  })

  it('does not call a failed merge a review, and shows a merge in progress', () => {
    const failed = event('run.merge_failed', { error: 'The base branch moved' })
    const refused = deployJourneyOf(detail('failed', [RETRIEVED, OPENED, REVIEW, failed]))
    assert.equal(refused?.outcome, 'merge-failed')
    assert.equal(refused?.steps[2]?.state, 'failed')
    const merging = deployJourneyOf(detail('publishing', [RETRIEVED, OPENED, REVIEW]))
    assert.equal(merging?.outcome, 'merging')
    assert.equal(merging?.steps[2]?.detail, 'Merging the pull request')
  })

  it('reads the workflow from an unfixable deploy and the real give-up reason', () => {
    const unfixable = event('run.unfixable_failure', {
      reason: 'The deploy failed on a secret',
      environment: 'production',
      workflowPath: '.github/workflows/deploy.yml',
      workflowName: 'Deploy',
    })
    const secret = deployJourneyOf(detail('failed', [unfixable]))
    assert.equal(secret?.environment, 'production')
    assert.equal(secret?.workflow?.path, '.github/workflows/deploy.yml')
    const gaveUp = event('run.gave_up', { attempts: 2, lastFailure: 'sandbox still red' })
    const stopped = deployJourneyOf(
      detail('failed', [
        RETRIEVED,
        gaveUp,
        event('run.failed', { reason: 'stopped after 2 attempts' }),
      ]),
    )
    assert.equal(stopped?.steps[1]?.detail, 'sandbox still red')
  })

  it('marks a heal that stopped before any pull request', () => {
    const gaveUp = event('run.gave_up', { error: 'Gave up after 2 attempts' })
    const journey = deployJourneyOf(detail('failed', [RETRIEVED, gaveUp]))
    assert.equal(journey?.outcome, 'stopped')
    assert.equal(journey?.steps[1]?.state, 'failed')
    assert.equal(journey?.steps[1]?.detail, 'Gave up after 2 attempts')
  })

  it('drops links that are not GitHub https pages', () => {
    const opened = event('run.pr_opened', { prNumber: 7, prUrl: 'javascript:alert(1)' })
    const failed = event('run.deploy_failed', { htmlUrl: 'http://github.com/acme/app/runs/1' })
    const journey = deployJourneyOf(detail('succeeded', [RETRIEVED, opened, MERGED, failed]))
    assert.equal(journey?.steps[1]?.url, null)
    assert.equal(journey?.steps[3]?.url, null)
  })

  it('falls back to the workflow path when the run has no workflow name', () => {
    const retrieved = event('run.retrieved', {
      kind: 'cd',
      workflowPath: '.github/workflows/ship.yml',
    })
    const journey = deployJourneyOf(detail('running', [retrieved]))
    assert.equal(journey?.environment, null)
    assert.equal(journey?.steps[0]?.detail, '.github/workflows/ship.yml failed at a1b2c3d')
  })
})

describe('visibleHealKind', () => {
  it('lets a deploy classification replace a stale ci, and keeps security and conflict', () => {
    assert.equal(visibleHealKind('ci', 'cd'), 'cd')
    assert.equal(visibleHealKind('cd', 'ci'), 'cd')
    assert.equal(visibleHealKind('security', 'cd'), 'security')
    assert.equal(visibleHealKind('cd', 'conflict'), 'conflict')
    assert.equal(visibleHealKind('ci', null), 'ci')
    assert.equal(visibleHealKind(null, null), null)
  })
})
