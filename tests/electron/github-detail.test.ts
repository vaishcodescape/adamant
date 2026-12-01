import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  loadCommitDetail,
  loadPullRequestDetail,
  mergePullRequest,
  type GhResult,
  type RunGh,
} from '../../apps/desktop/src/main/github-detail.mts'
import {
  groupCommitsByDay,
  mergeNotes,
} from '../../apps/desktop/src/renderer/lib/github/pull-request-view.ts'

const head = 'b'.repeat(40)
const repoSettings = {
  mergeCommitAllowed: true,
  squashMergeAllowed: true,
  rebaseMergeAllowed: false,
  viewerPermission: 'WRITE',
}
const pull = {
  number: 7,
  title: 'Add retries',
  body: 'Retries flaky uploads.',
  author: { login: 'octo' },
  url: 'https://github.com/acme/repo/pull/7',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'feature',
  baseRefName: 'main',
  headRefOid: head,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: '',
  additions: 3,
  deletions: 1,
  changedFiles: 1,
  createdAt: '2026-11-10T10:00:00Z',
  commits: [
    {
      oid: 'c'.repeat(40),
      messageHeadline: 'Retry uploads',
      messageBody: '',
      authoredDate: '2026-11-10T10:00:00Z',
      authors: [{ name: 'Octo', login: 'octo' }],
    },
  ],
  statusCheckRollup: [
    { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { __typename: 'StatusContext', context: 'ci/lint', state: 'PENDING' },
    { __typename: 'Something new' },
  ],
}
const diff = 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n'

/** A fake gh answering by subcommand, recording every call. */
function fakeGh(overrides: { pull?: object; merge?: GhResult; diff?: GhResult } = {}) {
  const calls: string[][] = []
  const run: RunGh = async (args) => {
    calls.push([...args])
    const json = (value: unknown): GhResult => ({
      ok: true,
      stdout: JSON.stringify(value),
      truncated: false,
    })
    if (args[0] === 'repo') return json(repoSettings)
    if (args[0] === 'pr' && args[1] === 'view') return json({ ...pull, ...overrides.pull })
    if (args[0] === 'pr' && args[1] === 'diff')
      return overrides.diff ?? { ok: true, stdout: diff, truncated: false }
    if (args[0] === 'pr' && args[1] === 'merge')
      return overrides.merge ?? { ok: true, stdout: '', truncated: false }
    if (args.includes('Accept: application/vnd.github.diff'))
      return overrides.diff ?? { ok: true, stdout: diff, truncated: false }
    return json({
      sha: head,
      html_url: `https://github.com/acme/repo/commit/${head}`,
      commit: {
        message: 'Fix it\n\nLonger body',
        author: { name: 'Octo', date: '2026-11-10T10:00:00Z' },
      },
      parents: [{ sha: 'a'.repeat(40) }],
    })
  }
  return { run, calls }
}

describe('commit detail', () => {
  it('reads the commit and its diff', async () => {
    const { run } = fakeGh()
    const commit = await loadCommitDetail('acme', 'repo', head, run)
    assert.equal(commit.message, 'Fix it\n\nLonger body')
    assert.deepEqual(commit.parents, ['a'.repeat(40)])
    assert.equal(commit.diff, diff)
    assert.equal(commit.truncated, false)
  })

  it('cuts a truncated diff at the last whole line', async () => {
    const { run } = fakeGh({ diff: { ok: true, stdout: 'line one\nline tw', truncated: true } })
    const commit = await loadCommitDetail('acme', 'repo', head, run)
    assert.equal(commit.diff, 'line one\n')
    assert.equal(commit.truncated, true)
  })

  it('refuses anything that is not a SHA before running gh', async () => {
    const { run, calls } = fakeGh()
    await assert.rejects(loadCommitDetail('acme', 'repo', '../../user', run), /not a commit SHA/)
    assert.deepEqual(calls, [])
  })
})

describe('pull request detail', () => {
  it('reads description, commits, checks and allowed merge methods', async () => {
    const { run } = fakeGh()
    const pr = await loadPullRequestDetail('acme', 'repo', 7, run)
    assert.equal(pr.body, 'Retries flaky uploads.')
    assert.equal(pr.reviewDecision, null)
    assert.deepEqual(pr.mergeMethods, ['squash', 'merge'])
    assert.deepEqual(pr.checks, [
      { name: 'test', state: 'success' },
      { name: 'ci/lint', state: 'pending' },
    ])
    assert.equal(pr.canMerge, true)
    assert.equal(pr.commits[0]?.author, 'octo')
  })

  it('keeps CI and CD when two workflows report the same job name', async () => {
    const { run } = fakeGh({
      pull: {
        statusCheckRollup: [
          {
            __typename: 'CheckRun',
            name: 'build',
            workflowName: 'CI',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
          },
          {
            __typename: 'CheckRun',
            name: 'build',
            workflowName: 'CD',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
          },
        ],
      },
    })
    const pr = await loadPullRequestDetail('acme', 'repo', 7, run)
    assert.deepEqual(
      pr.checks.map((item) => item.name),
      ['CI / build', 'CD / build'],
    )
  })

  it('does not offer to merge Adamant’s own fix branches', async () => {
    const { run } = fakeGh({ pull: { headRefName: 'adamant/123' } })
    const pr = await loadPullRequestDetail('acme', 'repo', 7, run)
    assert.equal(pr.canMerge, false)
    assert.match(pr.mergeBlockedReason ?? '', /heal review/)
  })

  it('does not offer to merge a draft', async () => {
    const { run } = fakeGh({ pull: { isDraft: true } })
    assert.equal((await loadPullRequestDetail('acme', 'repo', 7, run)).canMerge, false)
  })
})

describe('merging', () => {
  it('merges with the chosen method, pinned to the reviewed head', async () => {
    const { run, calls } = fakeGh()
    await mergePullRequest('acme', 'repo', 7, 'squash', head, run)
    assert.deepEqual(calls.at(-1), [
      'pr',
      'merge',
      '7',
      '--repo',
      'acme/repo',
      '--squash',
      '--match-head-commit',
      head,
    ])
  })

  it('refuses when new commits were pushed', async () => {
    const { run, calls } = fakeGh()
    await assert.rejects(
      mergePullRequest('acme', 'repo', 7, 'squash', 'd'.repeat(40), run),
      /New commits were pushed/,
    )
    assert.ok(!calls.some((args) => args[1] === 'merge'))
  })

  it('refuses a method the repository does not allow', async () => {
    const { run } = fakeGh()
    await assert.rejects(mergePullRequest('acme', 'repo', 7, 'rebase', head, run), /merge method/)
  })

  it('refuses Adamant’s own fix branches, read from GitHub rather than trusted', async () => {
    const { run, calls } = fakeGh({ pull: { headRefName: 'adamant/run-1' } })
    await assert.rejects(mergePullRequest('acme', 'repo', 7, 'squash', head, run), /heal review/)
    assert.ok(!calls.some((args) => args[1] === 'merge'))
  })

  it('passes on GitHub’s reason when it refuses', async () => {
    const { run } = fakeGh({
      merge: { ok: false, stderr: '\nX Pull request is not mergeable: base branch policy\n' },
    })
    await assert.rejects(
      mergePullRequest('acme', 'repo', 7, 'merge', head, run),
      /base branch policy/,
    )
  })
})

describe('commit timeline', () => {
  const commits = [
    { sha: '1', subject: 'a', author: 'x', date: '2026-11-09T10:00:00Z' },
    { sha: '3', subject: 'c', author: 'x', date: '2026-11-11T09:00:00Z' },
    { sha: '2', subject: 'b', author: 'x', date: '2026-11-11T08:00:00Z' },
  ]

  it('groups by day, newest first on a branch', () => {
    const groups = groupCommitsByDay(commits, 'newest')
    assert.equal(groups.length, 2)
    assert.deepEqual(
      groups.flatMap((group) => group.commits.map((commit) => commit.sha)),
      ['3', '2', '1'],
    )
  })

  it('lists a pull request’s commits oldest first', () => {
    const groups = groupCommitsByDay(commits, 'oldest')
    assert.deepEqual(
      groups.flatMap((group) => group.commits.map((commit) => commit.sha)),
      ['1', '2', '3'],
    )
  })
})

describe('merge notes', () => {
  it('reports failing checks and conflicts', async () => {
    const { run } = fakeGh({ pull: { mergeable: 'CONFLICTING' } })
    const pr = await loadPullRequestDetail('acme', 'repo', 7, run)
    const notes = mergeNotes({ ...pr, checks: [{ name: 't', state: 'failure' }] })
    assert.deepEqual(
      notes.map((note) => note.tone),
      ['bad', 'bad'],
    )
  })
})
