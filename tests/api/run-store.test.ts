import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type ActivityEvent } from '../../server/api/services/activityService.ts'
import { PATCH_DIFF_MAX_LENGTH, PR_BODY_MAX_LENGTH, RunDetailSchema } from '@adamant/contract'
import { createMemoryRunApiStore, RUN_LIST_LIMIT } from '../../server/api/services/runStore.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type InputOverrides = {
  repositoryId?: string
  sourceSha?: string
  idempotencyKey?: string
  userId?: string
}

function makeInput(overrides: InputOverrides = {}) {
  return {
    repositoryId: 'repo-1',
    sourceSha: 'abc123',
    idempotencyKey: 'key-1',
    userId: 'user-1',
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('createMemoryRunApiStore', () => {
  it('assigns kind ci by default and conflict when idempotency key starts with conflict:', async () => {
    const store = createMemoryRunApiStore()
    const { run: ciRun } = await store.create(makeInput({ idempotencyKey: 'workflow_run:123' }))
    assert.equal(ciRun.kind, 'ci')

    const { run: conflictRun } = await store.create(
      makeInput({ idempotencyKey: 'conflict:12:sha1:sha2' }),
    )
    assert.equal(conflictRun.kind, 'conflict')
  })

  it('stops a queued heal once, for the user who can see it', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create(makeInput())

    assert.equal(await store.stop('user-2', run.id), null)
    const first = await store.stop('user-1', run.id)
    assert.equal(first?.stopped, true)
    assert.equal(first?.run.status, 'aborted')
    const again = await store.stop('user-1', run.id)
    assert.equal(again?.stopped, false)
    assert.equal(again?.run.status, 'aborted')
    const detail = await store.detail('user-1', run.id)
    assert.ok(detail?.auditEvents.some((event) => event.eventType === 'run.stopped'))
  })

  it('resumes a stopped heal as the same run, and leaves one that is not stopped alone', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create(makeInput())

    assert.equal((await store.resume('user-1', run.id))?.resumed, false)
    await store.stop('user-1', run.id)
    assert.equal(await store.resume('user-2', run.id), null)
    const resumed = await store.resume('user-1', run.id)
    assert.equal(resumed?.resumed, true)
    assert.equal(resumed?.run.id, run.id)
    assert.equal(resumed?.run.status, 'queued')
    const detail = await store.detail('user-1', run.id)
    assert.ok(detail?.auditEvents.some((event) => event.eventType === 'run.resumed'))
  })

  // 1. First creation returns { run, created: true }
  it('returns a run summary and created: true on first create', async () => {
    const store = createMemoryRunApiStore()
    const result = await store.create(makeInput())

    assert.equal(result.created, true)
    assert.equal(result.run.status, 'queued')
    assert.equal(result.run.repositoryId, 'repo-1')
    assert.equal(result.run.sourceSha, 'abc123')
    assert.ok(typeof result.run.id === 'string' && result.run.id.length > 0)
  })

  // 2. Generated target branch and version
  it('sets targetBranch to adamant/{id} and version to 1', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create(makeInput())

    assert.equal(run.targetBranch, `adamant/${run.id}`)
    assert.equal(run.version, 1)
  })

  // 3. Initial run.queued audit event stored in detail
  it('detail includes a run.queued audit event with sourceSha in its payload', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create(makeInput())
    const detail = await store.detail('user-1', run.id)

    assert.ok(detail !== null)
    assert.equal(detail.auditEvents.length, 1)
    const event = detail.auditEvents[0]
    assert.ok(event !== undefined)
    assert.equal(event.eventType, 'run.queued')
    assert.deepEqual(event.payload, { sourceSha: 'abc123', execution: 'worker' })
    assert.equal(event.actorUserId, 'user-1')
    assert.equal(event.runId, run.id)
  })

  // 4. Idempotency — same key returns existing run
  it('returns the same run and created: false for the same repositoryId + idempotencyKey', async () => {
    const store = createMemoryRunApiStore()
    const first = await store.create(makeInput())
    const second = await store.create(makeInput())

    assert.equal(second.created, false)
    assert.equal(second.run.id, first.run.id)
  })

  // 4b. A replay keeps the first run as it was and announces nothing new
  it('a replay with a different sourceSha returns the original run and publishes once', async () => {
    const published: ActivityEvent[] = []
    const store = createMemoryRunApiStore({ activity: { publish: (e) => published.push(e) } })
    const first = await store.create(makeInput({ sourceSha: 'abc123' }))
    const replay = await store.create(makeInput({ sourceSha: 'fff999' }))

    assert.deepEqual(replay, { run: first.run, created: false })
    assert.equal(published.length, 1)
    assert.equal((await store.list('user-1')).length, 1)
  })

  // 4c. The key is scoped to the repository, like the Postgres unique index
  it('creates a separate run for the same idempotencyKey in another repository', async () => {
    const store = createMemoryRunApiStore()
    const first = await store.create(makeInput({ repositoryId: 'repo-1' }))
    const second = await store.create(makeInput({ repositoryId: 'repo-2' }))

    assert.equal(second.created, true)
    assert.notEqual(second.run.id, first.run.id)
  })

  // 5. Different idempotency key creates a separate run
  it('creates a separate run for a different idempotencyKey', async () => {
    const store = createMemoryRunApiStore()
    const first = await store.create(makeInput({ idempotencyKey: 'key-1' }))
    const second = await store.create(makeInput({ idempotencyKey: 'key-2' }))

    assert.equal(second.created, true)
    assert.notEqual(second.run.id, first.run.id)
  })

  // 6. list scoping — each user sees only their own runs
  it('list returns only runs belonging to the requesting user', async () => {
    const store = createMemoryRunApiStore()
    const r1 = await store.create(makeInput({ userId: 'user-1', idempotencyKey: 'k1' }))
    const r2 = await store.create(makeInput({ userId: 'user-2', idempotencyKey: 'k2' }))

    const list1 = await store.list('user-1')
    const list2 = await store.list('user-2')

    assert.equal(list1.length, 1)
    assert.equal(list1[0]?.id, r1.run.id)
    assert.equal(list2.length, 1)
    assert.equal(list2[0]?.id, r2.run.id)
  })

  // 7. list order — newest first (insertion-order reversal)
  it('list returns runs newest first', async () => {
    const store = createMemoryRunApiStore()
    const runA = (await store.create(makeInput({ idempotencyKey: 'a' }))).run
    const runB = (await store.create(makeInput({ idempotencyKey: 'b' }))).run

    const listed = await store.list('user-1')

    assert.equal(listed[0]?.id, runB.id)
    assert.equal(listed[1]?.id, runA.id)
  })

  // 8. list is capped at RUN_LIST_LIMIT
  it('list is capped at RUN_LIST_LIMIT', async () => {
    const store = createMemoryRunApiStore()
    const total = RUN_LIST_LIMIT + 1
    for (let i = 0; i < total; i++) {
      await store.create(makeInput({ idempotencyKey: `k${i}` }))
    }

    const listed = await store.list('user-1')
    assert.equal(listed.length, RUN_LIST_LIMIT)
  })

  // 9. detail — correct owner receives run + audit events
  it('detail returns the run and its audit events for the owner', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create(makeInput())
    const detail = await store.detail('user-1', run.id)

    assert.ok(detail !== null)
    assert.equal(detail.run.id, run.id)
    assert.ok(Array.isArray(detail.auditEvents))
  })

  // 9b. detail hands out a copy of the audit trail
  it('detail returns a copy, so changing it does not change the stored trail', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create(makeInput())
    const first = await store.detail('user-1', run.id)
    assert.ok(first !== null)
    first.auditEvents.length = 0

    assert.equal((await store.detail('user-1', run.id))?.auditEvents.length, 1)
  })

  // 10. detail — unknown run id returns null
  it('detail returns null for an unknown run id', async () => {
    const store = createMemoryRunApiStore()
    const result = await store.detail('user-1', 'does-not-exist')

    assert.equal(result, null)
  })

  // 11. detail — wrong user returns null
  it('detail returns null for a run owned by a different user', async () => {
    const store = createMemoryRunApiStore()
    const { run } = await store.create(makeInput({ userId: 'user-1' }))
    const result = await store.detail('user-2', run.id)

    assert.equal(result, null)
  })

  // 12. Eviction — oldest entry is dropped when capacity exceeds 1000
  it('drops the oldest entry when more than 1000 runs are stored', async () => {
    const store = createMemoryRunApiStore()

    // The first run to be evicted when the 1001st is inserted.
    const { run: first } = await store.create(makeInput({ idempotencyKey: 'first' }))
    const { run: second } = await store.create(makeInput({ idempotencyKey: 'second' }))

    // 999 more push the total to 1001, triggering eviction of `first` only.
    for (let i = 0; i < 999; i++) {
      await store.create(makeInput({ idempotencyKey: `evict-${i}` }))
    }

    assert.equal(await store.detail('user-1', first.id), null)
    assert.equal((await store.detail('user-1', second.id))?.run.id, second.id)

    // Eviction also forgets the key, so the same request starts a fresh run.
    const again = await store.create(makeInput({ idempotencyKey: 'first' }))
    assert.equal(again.created, true)
    assert.notEqual(again.run.id, first.id)
  })

  // 13. activity.publish — receives an audit:run.queued ActivityEvent
  it('calls activity.publish with an audit:run.queued event when option is set', async () => {
    const published: ActivityEvent[] = []
    const store = createMemoryRunApiStore({
      activity: { publish: (e) => published.push(e) },
    })

    await store.create(makeInput())

    assert.equal(published.length, 1)
    const event = published[0]
    assert.ok(event !== undefined)
    assert.equal(event.type, 'audit:run.queued')
    assert.ok(event.id.startsWith('audit_'))
    assert.equal(typeof event.timestamp, 'string')
    assert.equal(event.payload['eventType'], 'run.queued')
    assert.equal(event.payload['actorUserId'], 'user-1')
    assert.deepEqual(event.payload['payload'], { sourceSha: 'abc123', execution: 'worker' })
  })
})

// ---------------------------------------------------------------------------
// Sandbox results, PR publication and patch on the run
// ---------------------------------------------------------------------------

const PR = { prNumber: 7, prUrl: 'https://github.com/acme/app/pull/7' }

function fileDiff(path: string, added: number, removed: number): string {
  const lines = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${removed} +1,${added} @@`,
    ...Array.from({ length: removed }, (_, i) => `-old line ${i}`),
    ...Array.from({ length: added }, (_, i) => `+new line ${i}`),
  ]
  return lines.join('\n') + '\n'
}

async function setup() {
  const store = createMemoryRunApiStore()
  const { run } = await store.create(makeInput())
  return { store, id: run.id }
}

async function detailOf(store: ReturnType<typeof createMemoryRunApiStore>, id: string) {
  const detail = await store.detail('user-1', id)
  assert.ok(detail !== null)
  // What the store returns must satisfy the contract the CLI parses.
  RunDetailSchema.parse(detail)
  return detail
}

describe('run progress fields in the memory store', () => {
  it('leaves the summary keys absent on a run with no rows', async () => {
    const { store, id } = await setup()
    const [listed] = await store.list('user-1')
    const detail = await detailOf(store, id)

    for (const run of [listed, detail.run]) {
      assert.ok(run !== undefined)
      assert.equal('prNumber' in run, false)
      assert.equal('prUrl' in run, false)
      assert.equal('sandboxVerdict' in run, false)
      assert.equal('attempts' in run, false)
    }
    assert.deepEqual(detail.sandboxResults, [])
    assert.equal(detail.prPublication, null)
    assert.equal(detail.latestPatch, null)
  })

  it('sets the summary fields once rows exist, in list and in detail', async () => {
    const { store, id } = await setup()
    store.patchAttempt(id, { attemptNumber: 1, outcome: 'failed_validation', patchDiff: 'x' })
    store.patchAttempt(id, {
      attemptNumber: 2,
      outcome: 'success',
      patchDiff: fileDiff('a.ts', 1, 0),
    })
    store.sandboxResult(id, { attemptNumber: 1, verdict: 'fail' })
    store.sandboxResult(id, { attemptNumber: 2, verdict: 'pass' })
    store.prPublication(id, PR)

    const [listed] = await store.list('user-1')
    const detail = await detailOf(store, id)
    for (const run of [listed, detail.run]) {
      assert.ok(run !== undefined)
      assert.equal(run.prNumber, 7)
      assert.equal(run.prUrl, PR.prUrl)
      assert.equal(run.sandboxVerdict, 'pass')
      assert.equal(run.attempts, 2)
    }
  })

  it('lists sandbox results oldest first with null duration when none was given', async () => {
    const { store, id } = await setup()
    store.sandboxResult(id, { attemptNumber: 1, verdict: 'fail', durationMs: 1500 })
    store.sandboxResult(id, { attemptNumber: 2, verdict: 'pass' })

    const detail = await detailOf(store, id)
    assert.deepEqual(
      detail.sandboxResults.map(({ attempt, verdict, durationMs }) => ({
        attempt,
        verdict,
        durationMs,
      })),
      [
        { attempt: 1, verdict: 'fail', durationMs: 1500 },
        { attempt: 2, verdict: 'pass', durationMs: null },
      ],
    )
    assert.equal(detail.run.sandboxVerdict, 'pass')
  })

  it('rewrites a repeated attempt in place and counts it as the newest result', async () => {
    const { store, id } = await setup()
    store.sandboxResult(id, { attemptNumber: 1, verdict: 'fail' })
    store.sandboxResult(id, { attemptNumber: 2, verdict: 'error' })
    store.sandboxResult(id, { attemptNumber: 1, verdict: 'timeout' })

    const detail = await detailOf(store, id)
    assert.deepEqual(
      detail.sandboxResults.map((result) => [result.attempt, result.verdict]),
      [
        [2, 'error'],
        [1, 'timeout'],
      ],
    )
    assert.equal(detail.run.sandboxVerdict, 'timeout')
  })

  it('cuts a large diff at a line end and counts files over the whole diff', async () => {
    const { store, id } = await setup()
    // ~250 KB: 2 500 added lines of ~100 chars in one file, plus a second file.
    const bigLine = '+' + 'x'.repeat(98)
    const big = [
      'diff --git a/big.ts b/big.ts',
      '--- a/big.ts',
      '+++ b/big.ts',
      '@@ -1,3 +1,2500 @@',
      '-gone 1',
      '-gone 2',
      '-gone 3',
      ...Array.from({ length: 2500 }, () => bigLine),
    ].join('\n')
    const diff = big + '\n' + fileDiff('tail.ts', 4, 2)
    assert.ok(diff.length > 250_000)
    store.patchAttempt(id, { attemptNumber: 1, outcome: 'success', patchDiff: diff })
    store.sandboxResult(id, { attemptNumber: 1, verdict: 'pass', durationMs: 900 })
    store.prPublication(id, { ...PR, headSha: 'deadbeef' })

    const { latestPatch, prPublication } = await detailOf(store, id)
    assert.ok(latestPatch !== null)
    assert.equal(latestPatch.truncated, true)
    assert.ok(latestPatch.diff.length <= PATCH_DIFF_MAX_LENGTH)
    assert.ok(latestPatch.diff.endsWith('\n'))
    assert.ok(diff.startsWith(latestPatch.diff))
    assert.deepEqual(latestPatch.files, [
      { path: 'big.ts', additions: 2500, deletions: 3 },
      { path: 'tail.ts', additions: 4, deletions: 2 },
    ])
    assert.equal(prPublication?.headSha, 'deadbeef')
  })

  it('does not truncate a diff under the limit', async () => {
    const { store, id } = await setup()
    const diff = fileDiff('small.ts', 2, 1)
    store.patchAttempt(id, { attemptNumber: 1, outcome: 'success', patchDiff: diff })

    const { latestPatch } = await detailOf(store, id)
    assert.equal(latestPatch?.truncated, false)
    assert.equal(latestPatch?.diff, diff)
  })

  it('redacts token-shaped strings in the diff and the PR body', async () => {
    const { store, id } = await setup()
    const ghp = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0'
    const bearer = 'Bearer ' + 'Zy9Xw8Vu7Ts6Rq5Po4Nm'
    store.patchAttempt(id, {
      attemptNumber: 1,
      outcome: 'success',
      patchDiff: fileDiff('a.ts', 1, 0) + `+const token = '${ghp}'\n`,
    })
    store.prPublication(id, { ...PR, body: `Fixed it.\nAuthorization: ${bearer}\n` })

    const detail = await detailOf(store, id)
    const out = JSON.stringify(detail)
    assert.equal(out.includes(ghp), false)
    assert.equal(out.includes('a1B2c3D4e5F6g7H8i9J0'), false)
    assert.equal(out.includes('Zy9Xw8Vu7Ts6Rq5Po4Nm'), false)
    assert.ok(detail.latestPatch?.diff.includes('[redacted]'))
    assert.ok(detail.prPublication?.body?.includes('[redacted]'))
  })

  it('answers null body and headSha for a publication recorded without them', async () => {
    const { store, id } = await setup()
    store.prPublication(id, PR)

    const { prPublication } = await detailOf(store, id)
    assert.deepEqual(prPublication, {
      number: 7,
      url: PR.prUrl,
      headSha: null,
      body: null,
    })
  })

  it('cuts a PR body longer than the limit', async () => {
    const { store, id } = await setup()
    store.prPublication(id, { ...PR, body: 'b'.repeat(PR_BODY_MAX_LENGTH + 5_000) })

    const { prPublication } = await detailOf(store, id)
    assert.ok(prPublication?.body !== null && prPublication?.body !== undefined)
    assert.ok(prPublication.body.length <= PR_BODY_MAX_LENGTH)
  })

  it('has no latestPatch when only failed attempts exist', async () => {
    const { store, id } = await setup()
    store.patchAttempt(id, { attemptNumber: 1, outcome: 'failed_validation', patchDiff: 'a' })
    store.patchAttempt(id, { attemptNumber: 2, outcome: 'generation_error', patchDiff: '' })

    const detail = await detailOf(store, id)
    assert.equal(detail.latestPatch, null)
    assert.equal(detail.run.attempts, 2)
  })

  it('uses the newest success, and a rewritten attempt becomes the newest', async () => {
    const { store, id } = await setup()
    store.patchAttempt(id, {
      attemptNumber: 1,
      outcome: 'success',
      patchDiff: fileDiff('one.ts', 1, 0),
    })
    store.patchAttempt(id, {
      attemptNumber: 2,
      outcome: 'success',
      patchDiff: fileDiff('two.ts', 2, 0),
    })
    assert.deepEqual(
      (await detailOf(store, id)).latestPatch?.files.map((f) => f.path),
      ['two.ts'],
    )

    store.patchAttempt(id, {
      attemptNumber: 1,
      outcome: 'success',
      patchDiff: fileDiff('redo.ts', 3, 0),
    })
    const detail = await detailOf(store, id)
    assert.deepEqual(
      detail.latestPatch?.files.map((f) => f.path),
      ['redo.ts'],
    )
    assert.equal(detail.run.attempts, 2)
  })

  it('ignores records for unknown run ids', async () => {
    const { store } = await setup()
    store.sandboxResult('nope', { attemptNumber: 1, verdict: 'pass' })
    store.patchAttempt('nope', { attemptNumber: 1, outcome: 'success', patchDiff: 'x' })
    store.prPublication('nope', PR)

    assert.equal(await store.detail('user-1', 'nope'), null)
    const [listed] = await store.list('user-1')
    assert.ok(listed !== undefined)
    assert.equal('attempts' in listed, false)
  })

  it('keeps the first publication when a second is recorded', async () => {
    const { store, id } = await setup()
    store.prPublication(id, { ...PR, body: 'first' })
    store.prPublication(id, {
      prNumber: 99,
      prUrl: 'https://github.com/acme/app/pull/99',
      body: 'second',
    })

    const { prPublication, run } = await detailOf(store, id)
    assert.equal(prPublication?.number, 7)
    assert.equal(prPublication?.body, 'first')
    assert.equal(run.prNumber, 7)
  })

  it('hides the new fields from another user', async () => {
    const { store, id } = await setup()
    store.prPublication(id, PR)
    assert.equal(await store.detail('user-2', id), null)
  })
})
