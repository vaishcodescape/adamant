import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { buildHealTimeline, describeHealEvent, formatHealDuration, pullRequestStateLabel } =
  await import(`${SRC}/components/heals/heal-timeline.ts`)

interface Group {
  key: string
  stage: number
  title: string
  attempt: number | null
  state: string
  durationMs: number | null
  rows: { id: string; eventType: string; summary: string; tone: string }[]
}
interface Stage {
  title: string
  state: string
  durationMs: number | null
  groupKey: string | null
}

const T0 = Date.parse('2026-03-01T10:00:00.000Z')
let seq = 0
/** One audit event `second` seconds into the run. */
const ev = (eventType: string, payload: Record<string, unknown>, second: number) => ({
  id: `ev-${(seq += 1)}`,
  runId: 'run-1',
  eventType,
  payload,
  actorUserId: null,
  createdAt: new Date(T0 + second * 1000).toISOString(),
})

const upToPatched = () => [
  ev('run.queued', { sourceSha: 'ef0a50e82c1bf439a012de94821a001122334455' }, 0),
  ev('run.started', { retry: false }, 4),
  ev('run.diagnosing', { stage: 'diagnose', attempt: 1 }, 6),
  ev('run.diagnosed', { stage: 'diagnose', attempt: 1, durationMs: 38_400 }, 45),
  ev('run.planning', { stage: 'plan', attempt: 1 }, 46),
  ev('run.planned', { stage: 'plan', attempt: 1, durationMs: 21_900 }, 68),
  ev('run.patching', { stage: 'patch', attempt: 1 }, 69),
  ev(
    'run.patched',
    { stage: 'patch', attempt: 1, candidateHash: 'c9f3e1a0ffff', durationMs: 35_200 },
    105,
  ),
]
const PR = { prNumber: 97, prUrl: 'https://github.com/o/r/pull/97' }
const upToReview = () => [
  ...upToPatched(),
  ev('run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106),
  ev('run.sandboxed', { stage: 'sandbox', attempt: 1, verdict: 'pass', durationMs: 41_200 }, 148),
  ev('run.publishing', { stage: 'publish', attempt: 1 }, 150),
  ev('run.pr_opened', { stage: 'publish', attempt: 1, ...PR }, 175),
  ev('run.awaiting_review', PR, 176),
]

const build = (status: string, events: unknown[], prNumber: number | null = null) =>
  buildHealTimeline({ status, events, prNumber })
const titles = (groups: Group[]) => groups.map((g) => g.title)
const states = (stages: Stage[]) => stages.map((s) => s.state)

describe('heal timeline: grouping events by stage', () => {
  it('puts every event in its stage, in the order the pipeline ran them', () => {
    const events = upToReview()
    const timeline = build('awaiting_hitl', events)
    assert.deepEqual(titles(timeline.groups), [
      'Retrieve',
      'Diagnose',
      'Patch',
      'Sandbox',
      'Pull request',
      'Merge',
    ])
    // Planning is part of writing the patch, so its events sit in the Patch group.
    assert.deepEqual(
      timeline.groups[2].rows.map((r: { eventType: string }) => r.eventType),
      ['run.planning', 'run.planned', 'run.patching', 'run.patched'],
    )
    const shown = timeline.groups.flatMap((g: Group) => g.rows.map((r) => r.id))
    assert.deepEqual(
      shown,
      events.map((e) => e.id),
    )
  })

  it('sorts events that arrive out of order', () => {
    const events = upToPatched()
    const timeline = build('running', [...events].reverse())
    assert.deepEqual(titles(timeline.groups).slice(0, 3), ['Retrieve', 'Diagnose', 'Patch'])
    assert.equal(timeline.groups[0].rows[0].eventType, 'run.queued')
  })

  it('never drops an event it has not heard of: it joins the stage the run is in', () => {
    const events = [
      ...upToPatched().slice(0, 7),
      ev('model.call', { model: 'gpt-x', tokens: 1200, nested: { ignored: true } }, 80),
      ev('constructor', {}, 81),
    ]
    const timeline = build('running', events)
    const patch = timeline.groups.at(-1)
    assert.equal(patch.title, 'Patch')
    assert.deepEqual(
      patch.rows
        .slice(-2)
        .map((r: { eventType: string; summary: string }) => [r.eventType, r.summary]),
      [
        ['model.call', 'Model call: model gpt-x, tokens 1200'],
        ['constructor', 'Constructor'],
      ],
    )
    // A remark does not finish or fail the stage it lands in.
    assert.equal(timeline.stages[2].state, 'running')
  })

  it('files an unknown event under the stage its payload names', () => {
    const events = [...upToPatched(), ev('run.sandbox_warmed', { stage: 'sandbox' }, 106)]
    const timeline = build('running', events)
    assert.equal(timeline.groups.at(-1).title, 'Sandbox')
    assert.equal(timeline.groups.at(-1).rows[0].summary, 'Sandbox warmed')
  })

  it('gives a second repair attempt its own groups and reports each stage by its newest visit', () => {
    const events = [
      ...upToPatched(),
      ev('run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106),
      ev(
        'run.sandboxed',
        { stage: 'sandbox', attempt: 1, verdict: 'fail', durationMs: 39_000 },
        146,
      ),
      ev('run.diagnosing', { stage: 'diagnose', attempt: 2 }, 148),
      ev('run.diagnosed', { stage: 'diagnose', attempt: 2, durationMs: 20_000 }, 170),
      ev('run.patching', { stage: 'patch', attempt: 2 }, 171),
    ]
    const timeline = build('running', events)
    assert.deepEqual(
      timeline.groups.map((g: Group) => [g.key, g.attempt, g.state]),
      [
        ['0-0', null, 'done'],
        ['1-0', 1, 'done'],
        ['2-0', 1, 'done'],
        ['3-0', 1, 'failed'],
        ['1-1', 2, 'done'],
        ['2-1', 2, 'running'],
      ],
    )
    assert.equal(timeline.attempts, 2)
    // Sandbox has to run again for attempt 2, so it is waiting, not failed.
    assert.deepEqual(states(timeline.stages), [
      'done',
      'done',
      'running',
      'waiting',
      'waiting',
      'waiting',
    ])
    assert.equal(timeline.stages[1].groupKey, '1-1')
    assert.equal(timeline.stages[3].groupKey, '3-0')
  })
})

describe('heal timeline: where each stage stands', () => {
  it('shows the stage that is running and ends it with the working line', () => {
    const events = [...upToPatched(), ev('run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106)]
    const timeline = build('running', events)
    assert.deepEqual(states(timeline.stages), [
      'done',
      'done',
      'done',
      'running',
      'waiting',
      'waiting',
    ])
    assert.deepEqual(timeline.working, {
      verb: 'Proving',
      groupKey: '3-0',
      since: events.at(-1)?.createdAt,
    })
    assert.equal(timeline.closing, null)
  })

  it('opens the next stage as soon as the one before it finished', () => {
    const before = build('running', upToPatched())
    const starting = before.groups.at(-1)
    assert.deepEqual(
      [starting.title, starting.state, starting.rows.length],
      ['Sandbox', 'running', 0],
    )
    assert.equal(before.working.verb, 'Proving')
    // The first real event of that stage lands in the group that was already drawn.
    const after = build('running', [
      ...upToPatched(),
      ev('run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106),
    ])
    assert.equal(after.groups.at(-1).key, starting.key)
    assert.equal(after.working.groupKey, before.working.groupKey)
  })

  it('does not draw a stage as done when the run went past it without a word', () => {
    const events = [
      ev('run.queued', {}, 0),
      ev('run.started', { retry: false }, 2),
      ev('run.retrieved', { stage: 'retrieve', sources: ['a.py', 'b.py'], failingTests: ['t'] }, 9),
      ev('run.patching', { stage: 'patch', attempt: 1 }, 10),
    ]
    const timeline = build('running', events)
    assert.deepEqual(states(timeline.stages).slice(0, 3), ['done', 'skipped', 'running'])
    assert.equal(timeline.stages[1].groupKey, null)
    assert.equal(timeline.groups[0].rows[2].summary, '2 source files gathered, 1 failing test')
  })

  it('has nothing running while a run waits for a worker', () => {
    const timeline = build('queued', [ev('run.queued', { sourceSha: 'abcdef0123456' }, 0)])
    assert.deepEqual(states(timeline.stages), Array(6).fill('waiting'))
    assert.equal(timeline.working.verb, 'Queued')
    assert.equal(timeline.working.groupKey, null)
    assert.equal(timeline.groups[0].rows[0].summary, 'Queued for abcdef0')
  })

  it('a run with no events yet is retrieving', () => {
    const timeline = build('running', [])
    assert.equal(timeline.stages[0].state, 'running')
    assert.deepEqual(
      timeline.groups.map((g: Group) => [g.title, g.rows.length]),
      [['Retrieve', 0]],
    )
    assert.equal(timeline.working.verb, 'Retrieving')
  })

  it('marks a failed sandbox as failed and says the pipeline is retrying', () => {
    const events = [
      ...upToPatched(),
      ev('run.sandboxing', { stage: 'sandbox', attempt: 1 }, 106),
      ev('run.sandboxed', { stage: 'sandbox', attempt: 1, verdict: 'timeout' }, 400),
    ]
    const timeline = build('running', events)
    assert.equal(timeline.stages[3].state, 'failed')
    assert.equal(timeline.groups.at(-1).rows.at(-1).tone, 'destructive')
    assert.equal(timeline.groups.at(-1).rows.at(-1).summary, 'Sandbox timed out')
    assert.deepEqual([timeline.working.verb, timeline.working.groupKey], ['Retrying', null])
  })

  it('leaves the merge stage waiting on the reviewer once a pull request is open', () => {
    const timeline = build('awaiting_hitl', upToReview())
    assert.deepEqual(states(timeline.stages), ['done', 'done', 'done', 'done', 'done', 'review'])
    assert.equal(timeline.working, null)
    assert.deepEqual(timeline.closing, { text: 'Waiting for your review', tone: 'attention' })
  })

  it('reports the measured time of a stage, and its own first-to-last span when none was measured', () => {
    const timeline = build('awaiting_hitl', upToReview())
    assert.deepEqual(
      timeline.stages.map((s: Stage) => s.durationMs),
      // Retrieve and Pull request carry no measured time, so they run from their first event to
      // their last (0s to 4s, 150s to 175s). Patch is planning 21.9s plus patching 35.2s.
      [4000, 38_400, 57_100, 41_200, 25_000, null],
    )
  })

  it('does not count the wait for a review as time spent opening the pull request', () => {
    const events = [...upToReview().slice(0, -1), ev('run.merged', PR, 90_000)]
    const timeline = build('succeeded', events)
    assert.equal(timeline.stages[4].durationMs, 25_000)
    // One event has no span, so the merge shows no duration rather than a made-up one.
    assert.equal(timeline.stages[5].durationMs, null)
  })
})

describe('heal timeline: how a run ends', () => {
  it('closes a merged run with the pull request it merged', () => {
    const events = [...upToReview().slice(0, -1), ev('run.merged', PR, 300)]
    const timeline = build('succeeded', events)
    assert.deepEqual(states(timeline.stages), Array(6).fill('done'))
    assert.deepEqual(timeline.closing, { text: 'Merged pull request #97', tone: 'success' })
    // The publication row is the surer source when the caller has it.
    assert.equal(build('succeeded', events, 12).closing.text, 'Merged pull request #12')
    assert.equal(build('succeeded', []).closing.text, 'Merged')
  })

  it('closes a merged deploy whose next run failed as still failing', () => {
    const events = [
      ...upToReview().slice(0, -1),
      ev('run.merged', PR, 300),
      ev('run.deploy_failed', { error: 'Deploy workflow failed after PR merged' }, 400),
    ]
    const timeline = build('succeeded', events)
    assert.equal(timeline.stages[5]?.state, 'failed')
    assert.deepEqual(timeline.closing, { text: 'Deploy still failing', tone: 'destructive' })
  })

  it('closes a recovered deploy as recovered', () => {
    const events = [
      ...upToReview().slice(0, -1),
      ev('run.merged', PR, 300),
      ev('run.deploy_recovered', { workflowName: 'Deploy' }, 400),
    ]
    const timeline = build('succeeded', events)
    assert.equal(timeline.stages[5]?.state, 'done')
    assert.deepEqual(timeline.closing, { text: 'Deploy recovered', tone: 'success' })
  })

  it('closes a run that gave up with how many attempts it made and why', () => {
    const events = [
      ...upToPatched().slice(0, 7),
      ev('run.attempt_failed', { attempt: 1, reason: 'patch deletes the failing assertion' }, 118),
      ev('run.gave_up', { attempts: 2, lastFailure: 'tests still fail' }, 280),
    ]
    const timeline = build('failed', events)
    assert.deepEqual(timeline.closing, {
      text: 'Gave up after 2 attempts: tests still fail',
      tone: 'destructive',
    })
    assert.deepEqual(states(timeline.stages), [
      'done',
      'done',
      'failed',
      'waiting',
      'waiting',
      'waiting',
    ])
    assert.deepEqual(
      timeline.groups
        .at(-1)
        .rows.slice(-2)
        .map((r: { summary: string; tone: string }) => [r.summary, r.tone]),
      [
        ['Attempt 1 failed: patch deletes the failing assertion', 'destructive'],
        ['Gave up after 2 attempts: tests still fail', 'destructive'],
      ],
    )
  })

  it('closes a failed run with the last reason anything gave', () => {
    const events = [
      ...upToReview().slice(0, -2),
      ev('run.publish_failed', { error: 'GitHub answered 422' }, 160),
    ]
    const timeline = build('failed', events)
    assert.equal(timeline.closing.text, 'Failed: GitHub answered 422')
    assert.equal(timeline.stages[4].state, 'failed')
    assert.equal(build('failed', upToPatched()).closing.text, 'Failed')
  })

  it('closes an aborted run with the reason the review gave', () => {
    const events = [
      ...upToReview(),
      ev('run.aborted', { prNumber: 97, reason: 'The PR was closed without merging.' }, 900),
    ]
    const timeline = build('aborted', events)
    assert.equal(timeline.closing.text, 'Aborted: The PR was closed without merging.')
    assert.equal(timeline.stages[5].state, 'failed')
  })
})

describe('heal timeline: words', () => {
  it('writes one sentence per known event from what its payload holds', () => {
    const say = (type: string, payload: Record<string, unknown>) =>
      describeHealEvent(ev(type, payload, 0))
    assert.equal(say('run.started', { retry: true }), 'Worker picked the run up again')
    assert.equal(
      say('run.patched', { candidateHash: 'c9f3e1a0ffff' }),
      'Patch written, candidate c9f3e1a0',
    )
    assert.equal(say('run.sandboxed', { verdict: 'pass' }), 'Checks passed')
    assert.equal(say('run.pr_opened', { prNumber: 98 }), 'Opened pull request #98')
    assert.equal(say('run.pr_opened', {}), 'Opened the pull request')
    assert.equal(
      say('run.agent_tried', { try: 2, verdict: 'did not apply' }),
      'Try 2: did not apply',
    )
    assert.equal(say('run.gave_up', { attempts: 1 }), 'Gave up after 1 attempt')
  })

  it('says which provider hit a limit, what the heal switched to and when it resumes', () => {
    const say = (type: string, payload: Record<string, unknown>) =>
      describeHealEvent(ev(type, payload, 0))
    assert.equal(
      say('run.provider_switched', { from: 'claude', to: 'cursor', model: 'gpt-5' }),
      'Switched to Cursor (gpt-5)',
    )
    assert.equal(
      say('run.provider_limited', { provider: 'codex', quota: true }),
      'Codex has no quota left on this account',
    )
    assert.match(
      say('run.provider_limited', { provider: 'claude', limitedUntil: new Date().toISOString() }),
      /^Claude hit its usage limit, until \d/,
    )
    assert.match(
      say('run.limited', { provider: 'claude', resumeAt: new Date().toISOString() }),
      /^Waiting for the usage limit to reset; resumes \d/,
    )
    assert.match(
      say('run.sandbox_unavailable', {
        reason:
          "Docker could not pull python:3.12-slim: docker-credential-desktop is not on the worker's PATH.",
        resumeAt: new Date().toISOString(),
      }),
      /^Docker could not pull python:3\.12-slim: docker-credential-desktop is not on the worker's PATH; tries again \d/,
    )
    assert.equal(
      say('run.sandbox_unavailable', {}),
      'The sandbox could not run, so no fix could be tested',
    )
    assert.equal(
      say('run.provider_unavailable', { provider: 'cursor', reason: 'Install the Cursor CLI.' }),
      'Cursor could not run: Install the Cursor CLI.',
    )
  })

  it('formats durations the way the transcript prints them', () => {
    assert.equal(formatHealDuration(400), '<1s')
    assert.equal(formatHealDuration(41_200), '41s')
    assert.equal(formatHealDuration(125_000), '2m 5s')
    assert.equal(formatHealDuration(3_780_000), '1h 3m')
  })

  it('names the pull request state from the run status', () => {
    assert.equal(pullRequestStateLabel('awaiting_hitl'), 'Waiting for your review')
    assert.equal(pullRequestStateLabel('succeeded'), 'Merged')
    assert.equal(pullRequestStateLabel('publishing'), 'Open')
  })
})

describe('historical heal error presentation', () => {
  it('abstracts stored provider limits without claiming a retry is scheduled', () => {
    const event = ev(
      'run.attempt_failed',
      {
        attempt: 1,
        reason:
          '429 The usage limit has been reached\n\nTroubleshooting URL: https://docs.langchain.com/oss/javascript/langchain/errors/MODEL_RATE_LIMIT/',
      },
      1,
    )
    const summary = describeHealEvent(event)
    assert.equal(
      summary,
      'Attempt 1 failed: The coding provider reached its usage limit. Check provider usage before retrying.',
    )
    assert.equal(
      build('failed', [event]).closing.text,
      'Failed: The coding provider reached its usage limit. Check provider usage before retrying.',
    )
    assert.doesNotMatch(summary, /will retry|retry automatically|retrying automatically/i)
  })

  it('does not rewrite sandbox output that only quotes a provider usage limit', () => {
    const lastFailure =
      'Assertion failed: 429 The usage limit has been reached\n    at src/billing.ts:42:9'
    const event = ev('run.gave_up', { attempts: 2, lastFailure }, 1)
    const summary = describeHealEvent(event)
    assert.equal(
      summary,
      'Gave up after 2 attempts: Assertion failed: 429 The usage limit has been reached\n    at src/billing.ts:42:9',
    )
    assert.match(summary, /src\/billing\.ts:42:9/)
    assert.doesNotMatch(summary, /The coding provider reached its usage limit/)
    assert.equal(build('failed', [event]).closing.text, summary)
  })

  it('keeps GitHub and network rate-limit errors distinct from coding-provider limits', () => {
    const github = ev(
      'run.publish_failed',
      { error: 'GitHub API rate limit exceeded for this installation (HTTP 429).' },
      1,
    )
    const network = ev(
      'run.failed',
      { reason: 'HTTP 429 from the proxy: request rate limit exceeded.' },
      2,
    )

    assert.equal(
      describeHealEvent(github),
      'Could not open the pull request: GitHub API rate limit exceeded for this installation (HTTP 429).',
    )
    assert.equal(
      describeHealEvent(network),
      'Run failed: HTTP 429 from the proxy: request rate limit exceeded.',
    )
    assert.equal(
      build('failed', [github]).closing.text,
      'Failed: GitHub API rate limit exceeded for this installation (HTTP 429).',
    )
  })

  it('preserves useful success and non-error summaries', () => {
    assert.equal(describeHealEvent(ev('run.succeeded', {}, 1)), 'Run finished')
    assert.equal(
      describeHealEvent(ev('run.pr_opened', { prNumber: 97 }, 2)),
      'Opened pull request #97',
    )
    assert.equal(
      describeHealEvent(ev('agent.diagnostic', { message: 'Tests passed in 12s' }, 3)),
      'Agent diagnostic: message Tests passed in 12s',
    )
    assert.equal(describeHealEvent(ev('run.deploy_recovered', {}, 4)), 'Deploy recovered')
  })

  it('scrubs stored failure endpoints and worker paths in rows and closing lines', () => {
    for (const type of [
      'run.failed',
      'run.aborted',
      'run.gave_up',
      'run.publish_failed',
      'run.merge_failed',
      'run.deploy_failed',
    ]) {
      const reason =
        'GET /repos/acme/private failed at http://localhost:8787 from /srv/adamant/work/run-1; src/app.ts:42 is invalid'
      const event = ev(type, { reason, error: reason, lastFailure: reason }, 1)
      const shown =
        describeHealEvent(event) +
        ' ' +
        build(type === 'run.aborted' ? 'aborted' : 'failed', [event]).closing.text
      assert.doesNotMatch(shown, /localhost|8787|\/repos\/|\/srv\/adamant|http:/)
      assert.match(shown, /src\/app\.ts:42/)
    }

    const gaveUp = ev(
      'run.gave_up',
      {
        attempts: 2,
        lastFailure:
          'Tests failed at http://localhost:8787 from /srv/adamant/work/run-1; src/app.ts:42 is invalid',
      },
      2,
    )
    const closing = build('failed', [gaveUp]).closing.text
    assert.doesNotMatch(closing, /localhost|8787|\/srv\/adamant|http:/)
    assert.match(closing, /src\/app\.ts:42/)
  })

  it('scrubs unknown event fields before shortening them and leaves the source untouched', () => {
    const event = ev(
      'agent.diagnostic',
      {
        message: 'x'.repeat(65) + ' https://internal.example.test/very/long/request/path',
        file: 'src/app.ts:42',
      },
      1,
    )
    const original = structuredClone(event)
    assert.doesNotMatch(describeHealEvent(event), /https:|internal\.example/)
    assert.match(describeHealEvent(event), /src\/app\.ts:42/)
    assert.deepEqual(event, original)
  })
})
