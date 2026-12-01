import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  loadFailedJobLogs,
  loadRepositoryActivity,
} from '../../apps/desktop/src/main/repository-activity.mts'
import { repositoryHealth } from '../../apps/desktop/src/renderer/lib/github/repository-health.ts'

const check = {
  id: 1,
  name: 'Performance benchmark',
  head_sha: 'a'.repeat(40),
  head_branch: 'main',
  status: 'completed',
  conclusion: 'failure',
  html_url: 'https://github.com/acme/repo/actions/runs/1',
  updated_at: '2026-11-11T10:00:00Z',
}
const pr = {
  number: 7,
  title: 'Change behavior',
  headRefName: 'feature',
  baseRefName: 'main',
  headRefOid: 'b'.repeat(40),
  mergeable: 'CONFLICTING',
  url: 'https://github.com/acme/repo/pull/7',
  updatedAt: '2026-11-11T10:00:00Z',
  isDraft: false,
}

describe('repository activity', () => {
  it('keeps failures and PR conflicts when the independent commits read fails', async () => {
    const activity = await loadRepositoryActivity(
      'acme',
      'repo',
      async (endpoint) => {
        if (endpoint.includes('/commits'))
          throw new Error('private access denied token=never-relay-this')
        return { workflow_runs: [check] }
      },
      async () => [pr],
    )
    assert.equal(activity.checks.length, 1)
    assert.equal(activity.pullRequests[0]?.mergeable, 'CONFLICTING')
    assert.equal(activity.errors.length, 1)
    assert.ok(!JSON.stringify(activity).includes('never-relay-this'))
  })
  it('does not call a successful rerun an unresolved performance problem', async () => {
    const activity = await loadRepositoryActivity(
      'acme',
      'repo',
      async (endpoint) =>
        endpoint.includes('/commits')
          ? []
          : {
              workflow_runs: [
                check,
                { ...check, id: 2, conclusion: 'success', updated_at: '2026-11-11T11:00:00Z' },
              ],
            },
      async () => [pr],
    )
    const health = repositoryHealth(activity)
    assert.equal(health.failures.length, 1)
    assert.equal(health.openFailures.length, 0)
    assert.equal(health.performance[0]?.conclusion, 'success')
    assert.equal(health.conflicts.length, 1)
  })
  it('keeps CI and CD as separate rows when a push gives them the same title', async () => {
    const activity = await loadRepositoryActivity(
      'acme',
      'repo',
      async (endpoint) =>
        endpoint.includes('/commits')
          ? []
          : {
              workflow_runs: [
                {
                  ...check,
                  id: 1,
                  name: 'Ship the fix',
                  path: '.github/workflows/ci.yaml',
                  conclusion: 'failure',
                },
                {
                  ...check,
                  id: 2,
                  name: 'Ship the fix',
                  path: '.github/workflows/deploy.yaml@refs/heads/main',
                  conclusion: 'success',
                  html_url: 'https://github.com/acme/repo/actions/runs/2',
                  updated_at: '2026-11-11T11:00:00Z',
                },
              ],
            },
      async () => [],
    )
    assert.deepEqual(
      activity.checks.map((item) => item.workflow),
      ['.github/workflows/ci.yaml', '.github/workflows/deploy.yaml'],
    )
    const health = repositoryHealth(activity)
    assert.equal(health.current.length, 2)
    assert.deepEqual(
      health.openFailures.map((item) => item.workflow),
      ['.github/workflows/ci.yaml'],
    )
  })

  it('lets a newer run of the same workflow replace an older failure', () => {
    const health = repositoryHealth({
      checks: [
        {
          id: '1',
          name: 'Old subject',
          workflow: '.github/workflows/ci.yaml',
          sha: 'a'.repeat(40),
          branch: 'main',
          status: 'completed',
          conclusion: 'failure',
          url: 'https://github.com/acme/repo/actions/runs/1',
          updatedAt: '2026-11-11T10:00:00Z',
        },
        {
          id: '2',
          name: 'New subject',
          workflow: '.github/workflows/ci.yaml',
          sha: 'b'.repeat(40),
          branch: 'main',
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/acme/repo/actions/runs/2',
          updatedAt: '2026-11-11T11:00:00Z',
        },
      ],
      commits: [],
      pullRequests: [],
      errors: [],
      checkedAt: '2026-11-11T12:00:00Z',
    })
    assert.equal(health.current.length, 1)
    assert.equal(health.current[0]?.id, '2')
    assert.equal(health.openFailures.length, 0)
  })

  it('rejects activity linking outside the connected repository', async () => {
    await assert.rejects(
      loadRepositoryActivity(
        'acme',
        'repo',
        async (endpoint) =>
          endpoint.includes('/commits')
            ? []
            : { workflow_runs: [{ ...check, html_url: 'https://evil.example/login' }] },
        async () => [],
      ),
      /unexpected repository link/,
    )
  })

  it('reads the end of each failed job log, without timestamps, and skips what fails', async () => {
    const asked: string[] = []
    const logs = await loadFailedJobLogs(
      'acme',
      'repo',
      ['11', '11', '12', 'not-a-run'],
      async (endpoint) => {
        asked.push(endpoint)
        if (endpoint.includes('/runs/12/')) throw new Error('gone')
        return {
          jobs: [
            { id: 5, name: 'test', conclusion: 'failure' },
            { id: 6, name: 'lint', conclusion: 'success' },
            { id: 7, name: 'build', conclusion: 'failure' },
          ],
        }
      },
      async (endpoint) => {
        if (endpoint.endsWith('/jobs/7/logs')) throw new Error('expired')
        return '2026-11-13T10:00:00.1234567Z setup\n2026-11-13T10:00:01.0000000Z Error: boom token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n\u001b[31m##[error]Process completed with exit code 1.\u001b[0m\nPost job cleanup.\n[command]/usr/bin/git config --unset\n'
      },
    )
    assert.deepEqual(asked, [
      '/repos/acme/repo/actions/runs/11/jobs?filter=latest&per_page=100',
      '/repos/acme/repo/actions/runs/12/jobs?filter=latest&per_page=100',
    ])
    assert.equal(logs.split('=== job:').length, 2)
    assert.match(logs, /=== job: test ===\nsetup\nError: boom/)
    assert.doesNotMatch(logs, /2026-11-13T/)
    assert.ok(logs.endsWith('##[error]Process completed with exit code 1.'))
    assert.doesNotMatch(logs, /ghp_abcdefghijklmnopqrstuvwxyz0123456789/)
  })
})
