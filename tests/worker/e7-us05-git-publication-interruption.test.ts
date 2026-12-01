import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { compileHealGraph } from '../../server/agent/graph.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { GitCommandError, GitDeniedError, type GitWorkspace } from '../../server/worker/git.ts'
import { createGitHubGitProvider } from '../../server/worker/git-provider.ts'
import { type GitHubClient } from '../../server/worker/github.ts'
import { guardPublishing } from '../../server/worker/index.ts'
import { FencedWorkerError } from '../../server/worker/runs.ts'

const REPO = { owner: 'octo', name: 'repo', installationId: '1', defaultBranch: 'main' }
const SHA_A = 'a'.repeat(40)
const VALID_PATCH = [
  'diff --git a/src/math.ts b/src/math.ts',
  '--- a/src/math.ts',
  '+++ b/src/math.ts',
  '@@ -1,3 +1,3 @@',
  ' export function add(a: number, b: number) {',
  '-  return a - b',
  '+  return a + b',
  ' }',
].join('\n')

function baseGit(overrides: Partial<GitProvider> = {}): GitProvider {
  return {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => '1'.repeat(40),
    openPr: async () => ({ number: 1, url: 'https://github.com/octo/repo/pull/1', created: true }),
    mergePr: async () => {},
    getFailureLogs: async () => 'AssertionError: expected 3\n at src/math.ts:2:3',
    conflictStillActive: async () => false,
    readFile: async () => ({ path: 'src/math.ts', text: 'export function add(a,b){return a-b}' }),
    resetToBase: async () => {},
    listFiles: async () => ['src/math.ts'],
    search: async () => '',
    ...overrides,
  }
}

const passingSandbox: SandboxProvider = {
  runValidation: async () => ({
    verdict: 'pass',
    commands: ['node --test'],
    exitCode: 0,
    output: 'ok',
  }),
}

describe('E7 US-05 — Git Publication Interruption', () => {
  it('reconciles existing PR after crash at git.push.after and prevents duplicate PR creation', async () => {
    const runId = 'run-pub-interrupt'
    const pushedHead = '9'.repeat(40)
    const remoteState = {
      branchHead: null as string | null,
      prs: [] as Array<{
        number: number
        headSha: string
        merged: boolean
        closedByMaintainer?: boolean
      }>,
    }

    const injector = createTestFaultInjector([
      {
        checkpoint: 'git.push.after',
        runId,
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => {
            const err = new Error('GitHub API timeout after branch push') as Error & {
              name: string
            }
            err.name = 'TimeoutError'
            return err
          },
        },
      },
    ])

    const gitProvider = baseGit({
      findPr: async () => {
        const existing = remoteState.prs[0]
        if (!existing) return null
        return {
          number: existing.number,
          url: `https://github.com/octo/repo/pull/${existing.number}`,
          headSha: existing.headSha,
          state: 'open',
          merged: existing.merged,
        }
      },
      push: async () => {
        remoteState.branchHead = pushedHead
        return pushedHead
      },
      openPr: async () => {
        const [existing] = remoteState.prs
        if (existing) {
          return {
            number: existing.number,
            url: `https://github.com/octo/repo/pull/${existing.number}`,
            headSha: existing.headSha,
            state: 'open',
            created: false,
          }
        }
        const pr = { number: 88, headSha: pushedHead, merged: false }
        remoteState.prs.push(pr)
        return {
          number: pr.number,
          url: 'https://github.com/octo/repo/pull/88',
          headSha: pushedHead,
          state: 'open',
          created: true,
        }
      },
    })

    const recorder1 = createMemoryRecorder()
    const graph1 = compileHealGraph({
      git: gitProvider,
      sandbox: passingSandbox,
      recorder: recorder1,
      faultInjector: injector,
      autoMerge: async () => false,
      repair: {
        repair: async () => ({ diagnosis: 'd', plan: 'p', patch: VALID_PATCH }),
      },
    })

    // Attempt 1 crashes right after git.push before PR opens
    await assert.rejects(
      () =>
        graph1.invoke({
          runId,
          repository: REPO,
          baseSha: SHA_A,
          kind: 'ci',
          attemptNumber: 0,
          maxAttempts: 2,
        }),
      /GitHub API timeout after branch push/,
    )
    assert.equal(remoteState.branchHead, pushedHead)
    assert.equal(remoteState.prs.length, 0)
    assert.equal(recorder1.publications.length, 0)

    // Attempt 2 recovers cleanly and creates exactly one PR
    const recorder2 = createMemoryRecorder()
    const graph2 = compileHealGraph({
      git: gitProvider,
      sandbox: passingSandbox,
      recorder: recorder2,
      faultInjector: injector,
      autoMerge: async () => false,
      repair: {
        repair: async () => ({ diagnosis: 'd', plan: 'p', patch: VALID_PATCH }),
      },
    })

    const out2 = await graph2.invoke({
      runId,
      repository: REPO,
      baseSha: SHA_A,
      kind: 'ci',
      attemptNumber: 0,
      maxAttempts: 2,
    })
    assert.equal(out2.status, 'awaiting_hitl')
    assert.equal(remoteState.prs.length, 1)
    assert.equal(recorder2.publications[0]?.prNumber, 88)

    // Attempt 3 preflight reconciles human-closed PR without opening duplicate or overwriting branch
    const humanClosedGit = baseGit({
      findPr: async () => ({
        number: 88,
        url: 'https://github.com/octo/repo/pull/88',
        headSha: pushedHead,
        state: 'closed',
        merged: false,
        closedByMaintainer: true,
      }),
      openPr: async () => {
        throw new Error('openPr must never be called after maintainer closed PR')
      },
    })
    const recorder3 = createMemoryRecorder()
    const out3 = await compileHealGraph({
      git: humanClosedGit,
      sandbox: passingSandbox,
      recorder: recorder3,
      autoMerge: async () => false,
      repair: {
        repair: async () => ({ diagnosis: 'd', plan: 'p', patch: VALID_PATCH }),
      },
    }).invoke({
      runId,
      repository: REPO,
      baseSha: SHA_A,
      kind: 'ci',
      attemptNumber: 0,
      maxAttempts: 2,
    })
    assert.equal(out3.status, 'awaiting_hitl')
    assert.match(out3.error ?? '', /closed by a human maintainer/)
  })

  it('detects unexplained remote branch divergence on non-fast-forward push and handles identical remote tip safely', async () => {
    const runId = '00000000-0000-4000-8000-000000000505'
    const headSha = 'c'.repeat(40)
    const rogueSha = 'f'.repeat(40)
    const audits: Array<{ event: string; payload: Record<string, unknown> }> = []

    // 1. Unexplained remote tip by non-bot actor fails closed with audit event
    const divergingWorkspace = {
      agentBranch: `adamant/${runId}`,
      push: async () => {
        throw new GitCommandError('git push failed: ! [rejected] (stale info)', 1)
      },
      getHeadSha: async () => headSha,
    } as unknown as GitWorkspace

    let branchReads = 0
    const divergingGithub = {
      branchHead: async () => {
        branchReads += 1
        return branchReads === 1 ? null : rogueSha
      },
      getCommit: async () => ({
        sha: rogueSha,
        author: { login: 'rogue-user' },
        commit: { message: 'manual force push' },
      }),
    } as unknown as GitHubClient

    const provider1 = createGitHubGitProvider(
      {
        runId,
        owner: 'octo',
        name: 'repo',
        installationId: '1',
        baseSha: SHA_A,
        defaultBranch: 'main',
        recorder: {
          audit: async (event, payload) => {
            audits.push({ event, payload })
          },
        },
      },
      divergingWorkspace,
      divergingGithub,
    )

    await assert.rejects(() => provider1.push(`adamant/${runId}`), GitDeniedError)
    assert.equal(audits[0]?.event, 'run.remote_branch_divergence_unexplained')
    assert.equal(audits[0]?.payload.reason, 'remote_commit_author_not_adamant_bot')

    // 2. Identical remote tip (previous push succeeded before ACK returned) returns idempotently
    let reads2 = 0
    const idempotentProvider = createGitHubGitProvider(
      {
        runId,
        owner: 'octo',
        name: 'repo',
        installationId: '1',
        baseSha: SHA_A,
      },
      divergingWorkspace,
      {
        branchHead: async () => {
          reads2 += 1
          return reads2 === 1 ? null : headSha
        },
      } as unknown as GitHubClient,
    )
    const settled = await idempotentProvider.push(`adamant/${runId}`)
    assert.equal(settled, headSha)
  })

  it('prevents a stale worker whose lease expired right before git.push or openPr from publishing', async () => {
    let pushCalls = 0
    let prCalls = 0
    let leaseActive = false
    const guarded = guardPublishing(
      baseGit({
        push: async () => {
          pushCalls += 1
          return 'd'.repeat(40)
        },
        openPr: async () => {
          prCalls += 1
          return { number: 99, url: 'https://github.com/octo/repo/pull/99' }
        },
      }),
      async () => false,
      async () => {
        if (!leaseActive) throw new FencedWorkerError('lease superseded')
      },
    )

    await assert.rejects(() => guarded.push('adamant/run-stale'), FencedWorkerError)
    await assert.rejects(
      () => guarded.openPr('adamant/run-stale', 'main', 't', 'b'),
      FencedWorkerError,
    )
    assert.equal(pushCalls, 0)
    assert.equal(prCalls, 0)
    leaseActive = true
    assert.equal(await guarded.push('adamant/run-stale'), 'd'.repeat(40))
    assert.equal(pushCalls, 1)
  })
})
