import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BadResponseError, runDetail } from '../../apps/desktop/src/main/validate.mts'

const run = {
  id: 'run-1',
  repositoryId: 'repo-1',
  sourceSha: 'a'.repeat(40),
  targetBranch: 'adamant/run-1',
  status: 'awaiting_hitl',
  version: 3,
  createdAt: '2026-11-10T10:00:00.000Z',
  updatedAt: '2026-11-10T10:05:00.000Z',
}

const full = {
  run,
  auditEvents: [],
  sandboxResults: [
    { attempt: 1, verdict: 'fail', durationMs: 4200, createdAt: '2026-11-10T10:02:00.000Z' },
    { attempt: 2, verdict: 'pass', durationMs: null, createdAt: '2026-11-10T10:04:00.000Z' },
  ],
  prPublication: {
    number: 97,
    url: 'https://github.com/vaishcodescape/adamant/pull/97',
    headSha: 'b'.repeat(40),
    body: 'Fixes the token check.',
  },
  latestPatch: {
    diff: '--- a/x\n+++ b/x\n',
    truncated: false,
    files: [{ path: 'x', additions: 1, deletions: 0 }],
  },
}

describe('runDetail', () => {
  it('keeps the sandbox results, the pull request and the patch', () => {
    const detail = runDetail(full)
    assert.deepEqual(
      detail.sandboxResults.map((result) => [result.attempt, result.verdict, result.durationMs]),
      [
        [1, 'fail', 4200],
        [2, 'pass', null],
      ],
    )
    assert.equal(detail.prPublication?.number, 97)
    assert.equal(detail.prPublication?.url, 'https://github.com/vaishcodescape/adamant/pull/97')
    assert.deepEqual(detail.latestPatch?.files, [{ path: 'x', additions: 1, deletions: 0 }])
  })

  it('reads an API from before those fields as no results, no pull request and no patch', () => {
    const detail = runDetail({ run, auditEvents: [] })
    assert.deepEqual(detail.sandboxResults, [])
    assert.equal(detail.prPublication, null)
    assert.equal(detail.latestPatch, null)
  })

  it('refuses a pull request link that is not https', () => {
    for (const url of [
      'http://github.com/x/y/pull/1',
      'javascript:alert(1)',
      'file:///etc/passwd',
    ]) {
      assert.throws(
        () => runDetail({ ...full, prPublication: { ...full.prPublication, url } }),
        BadResponseError,
        url,
      )
    }
  })

  it('refuses a sandbox verdict or a patch file it does not know the shape of', () => {
    assert.throws(
      () =>
        runDetail({
          ...full,
          sandboxResults: [{ attempt: 1, verdict: 'maybe', createdAt: run.createdAt }],
        }),
      BadResponseError,
    )
    assert.throws(
      () =>
        runDetail({
          ...full,
          latestPatch: { diff: '', truncated: false, files: [{ path: 'x', additions: -1 }] },
        }),
      BadResponseError,
    )
  })
})

describe('run summary pull request link', () => {
  it('passes on a GitHub pull request link and drops anything else', () => {
    const linked = runDetail({
      ...full,
      run: { ...run, prNumber: 97, prUrl: 'https://github.com/vaishcodescape/adamant/pull/97' },
    })
    assert.equal(linked.run.prUrl, 'https://github.com/vaishcodescape/adamant/pull/97')
    assert.equal(linked.run.prNumber, 97)
    for (const prUrl of ['https://evil.example/pull/97', 'javascript:alert(1)']) {
      const dropped = runDetail({ ...full, run: { ...run, prNumber: 97, prUrl } })
      assert.equal(dropped.run.prUrl, undefined)
      assert.equal(dropped.run.prNumber, undefined)
    }
  })
})
