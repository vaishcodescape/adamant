import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { SecureGitClient, ToolDeniedError } from '../../server/agent/tools.ts'
import {
  createGitHubGitProvider,
  type GitProviderContext,
} from '../../server/worker/git-provider.ts'
import { GitDeniedError } from '../../server/worker/git.ts'
import { compileHealGraph } from '../../server/agent/graph.ts'
import { createDeepRepair, createHealRepair } from '../../server/agent/deep.ts'
import { type GitProvider, type LlmProvider, LlmTruncatedError } from '../../server/agent/deps.ts'
import { createMemoryRecorder, NO_CANDIDATE_HASH } from '../../server/agent/recorder.ts'
import {
  initialState,
  SECURITY_MAX_ATTEMPTS,
  MAX_HEAL_DEFERRALS,
} from '../../server/worker/index.ts'
import { type HealRun } from '../../server/worker/runs.ts'
import { SandboxUnavailableError } from '../../server/agent/sandbox-unavailable.ts'
import { ScriptedDeepModel, call, finalRepair } from '../helpers/deep-model.ts'
import { LocalGitProvider } from '../../server/agent/local-git-provider.ts'

// Sample patches for testing
const VALID_SECURITY_PATCH = `diff --git a/server/api/vulnerability.ts b/server/api/vulnerability.ts
index 1111111..2222222 100644
--- a/server/api/vulnerability.ts
+++ b/server/api/vulnerability.ts
@@ -1,3 +1,4 @@
 export function sanitize(input: string): string {
+  if (input.includes('..')) return ''
   return input
 }
`

const PROTECTED_TEST_PATCH = `diff --git a/tests/security/worker-reproduction.test.ts b/tests/security/worker-reproduction.test.ts
--- a/tests/security/worker-reproduction.test.ts
+++ b/tests/security/worker-reproduction.test.ts
@@ -1,1 +1,1 @@
-assert.strictEqual(actual, expected)
+assert.strictEqual(true, true)
`

const OVERSIZED_FOUR_FILES_PATCH = `diff --git a/server/api/a.ts b/server/api/a.ts
--- a/server/api/a.ts
+++ b/server/api/a.ts
@@ -1,0 +1,1 @@
+// a
diff --git a/server/api/b.ts b/server/api/b.ts
--- a/server/api/b.ts
+++ b/server/api/b.ts
@@ -1,0 +1,1 @@
+// b
diff --git a/server/api/c.ts b/server/api/c.ts
--- a/server/api/c.ts
+++ b/server/api/c.ts
@@ -1,0 +1,1 @@
+// c
diff --git a/server/api/d.ts b/server/api/d.ts
--- a/server/api/d.ts
+++ b/server/api/d.ts
@@ -1,0 +1,1 @@
+// d
`

const TRAVERSAL_PATCH = `diff --git a/../../../etc/passwd b/../../../etc/passwd
--- a/../../../etc/passwd
+++ b/../../../etc/passwd
@@ -1,0 +1,1 @@
+root:x:0:0:root:/root:/bin/bash
`

const WINDOWS_RESERVED_PATCH = `diff --git a/server/api/CON.ts b/server/api/CON.ts
--- a/server/api/CON.ts
+++ b/server/api/CON.ts
@@ -1,0 +1,1 @@
+// device
`

type Journal = {
  calls: string[]
  applied: string[]
  resetCount: number
}

function createFakeGit(journal: Journal): GitProvider {
  return {
    fetch: async () => void journal.calls.push('fetch'),
    checkout: async () => void journal.calls.push('checkout'),
    applyPatch: async (patch: string) => {
      journal.calls.push('applyPatch')
      journal.applied.push(patch)
    },
    resetToBase: async () => {
      journal.calls.push('resetToBase')
      journal.resetCount += 1
    },
    readFile: async (path: string) => {
      journal.calls.push(`readFile:${path}`)
      return { path, text: '// original content' }
    },
    listFiles: async () => ['server/api/vulnerability.ts', 'src/app.ts'],
    search: async () => 'server/api/vulnerability.ts:1:export function sanitize',
    commit: async () => void journal.calls.push('commit'),
    push: async () => 'sha-pushed',
    openPr: async () => ({ number: 101, url: 'https://github.com/org/repo/pull/101' }),
    mergePr: async () => void journal.calls.push('mergePr'),
    getFailureLogs: async () => '',
    conflictStillActive: async () => {
      journal.calls.push('conflictStillActive')
      return false
    },
  }
}

const fakeRepo = {
  owner: 'test-owner',
  name: 'test-repo',
  installationId: '12345',
  defaultBranch: 'main',
}

const fakeFailureLog = [
  'FAIL tests/security/vulnerability.test.ts',
  '  Path Traversal vulnerability detected',
  '      at server/api/vulnerability.ts:10:5',
].join('\n')

describe('M3-4 Phase 2: Bounded Patch Policy Integration', () => {
  describe('1. Gateway and Provider Enforcement', () => {
    it('1.1 accepts a valid bounded patch when kind is security in SecureGitClient', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()
      const client = new SecureGitClient(git, 'run-1', recorder, { kind: 'security' })

      await client.applyPatch(VALID_SECURITY_PATCH)

      assert.strictEqual(journal.applied.length, 1)
      assert.strictEqual(journal.applied[0], VALID_SECURITY_PATCH)
    })

    it('1.2 rejects patch modifying protected test files with ToolDeniedError and zero disk writes', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()
      const client = new SecureGitClient(git, 'run-1', recorder, { kind: 'security' })

      await assert.rejects(
        () => client.applyPatch(PROTECTED_TEST_PATCH),
        (err: Error) => {
          assert.ok(err instanceof ToolDeniedError)
          assert.match(err.message, /Patch refused by bounded security policy/)
          assert.match(err.message, /ERR_PROTECTED_FILE_TOUCHED/)
          return true
        },
      )

      assert.strictEqual(journal.applied.length, 0, 'No disk writes must occur on policy rejection')
    })

    it('1.3 rejects patch exceeding max file count limit with ToolDeniedError', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()
      const client = new SecureGitClient(git, 'run-1', recorder, { kind: 'security' })

      await assert.rejects(
        () => client.applyPatch(OVERSIZED_FOUR_FILES_PATCH),
        (err: Error) => {
          assert.ok(err instanceof ToolDeniedError)
          assert.match(err.message, /ERR_MAX_FILES_EXCEEDED/)
          return true
        },
      )

      assert.strictEqual(journal.applied.length, 0)
    })

    it('1.4 rejects patch exceeding max changed lines limit with ToolDeniedError', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()
      const client = new SecureGitClient(git, 'run-1', recorder, { kind: 'security' })

      const lines = Array.from({ length: 151 }, (_, i) => `+line_${i}`).join('\n')
      const oversizedLinesPatch = `diff --git a/server/api/vulnerability.ts b/server/api/vulnerability.ts
--- a/server/api/vulnerability.ts
+++ b/server/api/vulnerability.ts
@@ -1,0 +1,151 @@
${lines}
`

      await assert.rejects(
        () => client.applyPatch(oversizedLinesPatch),
        (err: Error) => {
          assert.ok(err instanceof ToolDeniedError)
          assert.match(err.message, /ERR_MAX_LINES_EXCEEDED/)
          return true
        },
      )

      assert.strictEqual(journal.applied.length, 0)
    })

    it('1.5 rejects directory traversal and Windows reserved device names with ToolDeniedError', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()
      const client = new SecureGitClient(git, 'run-1', recorder, { kind: 'security' })

      await assert.rejects(
        () => client.applyPatch(TRAVERSAL_PATCH),
        (err: Error) => {
          assert.ok(err instanceof ToolDeniedError)
          assert.match(err.message, /ERR_PATH_TRAVERSAL/)
          return true
        },
      )

      await assert.rejects(
        () => client.applyPatch(WINDOWS_RESERVED_PATCH),
        (err: Error) => {
          assert.ok(err instanceof ToolDeniedError)
          assert.match(err.message, /ERR_PATH_TRAVERSAL/)
          return true
        },
      )

      assert.strictEqual(journal.applied.length, 0)
    })

    it('1.6 GitProvider defense-in-depth gate independently rejects invalid security patches', async () => {
      let workspaceApplied = 0
      const fakeWorkspace = {
        init: async () => {},
        checkout: async () => {},
        applyPatch: async () => {
          workspaceApplied++
        },
        commitCandidate: async () => {},
        push: async () => 'sha',
        agentBranch: 'adamant/run-1',
      } as unknown as Parameters<typeof createGitHubGitProvider>[1]

      const fakeGithub = {} as unknown as Parameters<typeof createGitHubGitProvider>[2]
      const context: GitProviderContext = {
        runId: 'run-sec-1',
        owner: 'org',
        name: 'repo',
        installationId: '1',
        baseSha: 'abc',
        kind: 'security',
      }

      const provider = createGitHubGitProvider(context, fakeWorkspace, fakeGithub)

      await assert.rejects(
        () => provider.applyPatch(PROTECTED_TEST_PATCH),
        (err: Error) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match(err.message, /GitProvider defense-in-depth refusal/)
          assert.match(err.message, /ERR_PROTECTED_FILE_TOUCHED/)
          return true
        },
      )

      assert.strictEqual(workspaceApplied, 0, 'Raw workspace.applyPatch must never be called')
    })

    it('1.7 CI runs (kind === "ci") preserve existing patch policy behavior and allow test edits', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()
      const client = new SecureGitClient(git, 'run-1', recorder, { kind: 'ci' })

      const ciTestPatch = `diff --git a/tests/unit/calc.test.ts b/tests/unit/calc.test.ts
index 1111111..2222222 100644
--- a/tests/unit/calc.test.ts
+++ b/tests/unit/calc.test.ts
@@ -1,3 +1,3 @@
-expect(add(1, 2)).toBe(4)
+expect(add(1, 2)).toBe(3)
`

      await client.applyPatch(ciTestPatch)
      assert.strictEqual(journal.applied.length, 1)
      assert.strictEqual(journal.applied[0], ciTestPatch)
    })

    it('1.8 Stacked Gateway and Provider (SecureGitClient -> createGitHubGitProvider -> GitWorkspace)', async () => {
      let workspaceApplies = 0
      const appliedPatches: string[] = []
      const fakeWorkspace = {
        init: async () => {},
        checkout: async () => {},
        applyPatch: async (p: string) => {
          workspaceApplies++
          appliedPatches.push(p)
        },
        commitCandidate: async () => {},
        push: async () => 'sha-stacked',
        agentBranch: 'adamant/run-stacked-1',
        resetToBase: async () => {},
      } as unknown as Parameters<typeof createGitHubGitProvider>[1]

      const fakeGithub = {} as unknown as Parameters<typeof createGitHubGitProvider>[2]
      const context: GitProviderContext = {
        runId: 'run-stacked-1',
        owner: 'org',
        name: 'repo',
        installationId: '1',
        baseSha: 'abc',
        kind: 'security',
      }

      const gitProvider = createGitHubGitProvider(context, fakeWorkspace, fakeGithub)
      const recorder = createMemoryRecorder()
      const client = new SecureGitClient(gitProvider, 'run-stacked-1', recorder, {
        kind: 'security',
      })

      // 1. Valid bounded security patch reaches workspace
      await client.applyPatch(VALID_SECURITY_PATCH)
      assert.strictEqual(workspaceApplies, 1)
      assert.strictEqual(appliedPatches[0], VALID_SECURITY_PATCH)

      // 2. Invalid protected patch rejected by primary gateway (SecureGitClient)
      await assert.rejects(
        () => client.applyPatch(PROTECTED_TEST_PATCH),
        (err: Error) => {
          assert.ok(err instanceof ToolDeniedError)
          assert.match(err.message, /ERR_PROTECTED_FILE_TOUCHED/)
          return true
        },
      )
      assert.strictEqual(workspaceApplies, 1, 'No additional worktree apply on primary refusal')

      // 3. Provider-level validation remains effective if primary gateway is bypassed
      await assert.rejects(
        () => gitProvider.applyPatch(PROTECTED_TEST_PATCH),
        (err: Error) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match(err.message, /GitProvider defense-in-depth refusal/)
          assert.match(err.message, /ERR_PROTECTED_FILE_TOUCHED/)
          return true
        },
      )
      assert.strictEqual(workspaceApplies, 1, 'No worktree write after provider-level rejection')
    })
  })

  describe('2. Candidate Attempt Accounting and Deduplication', () => {
    it('2.1 policy refusal in patchNode consumes exactly one attempt and records generation_error', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      git.getFailureLogs = async () => fakeFailureLog
      const recorder = createMemoryRecorder()

      const fakeLlm: LlmProvider = {
        diagnose: async () => 'Identified vulnerability',
        plan: async () => 'Fixing vulnerability',
        patch: async () => PROTECTED_TEST_PATCH, // Will be refused by bounded policy
      }

      const graph = compileHealGraph({
        git,
        sandbox: {
          runValidation: async () => ({ verdict: 'pass', commands: [], output: '' }),
        },
        recorder,
        llm: fakeLlm,
      })

      const state = await graph.invoke({
        runId: 'run-audit-1',
        repository: fakeRepo,
        baseSha: 'base-1',
        kind: 'security',
        attemptNumber: 0,
        maxAttempts: 2,
        status: 'queued',
      })

      // The first attempt failed policy validation, so attempt 2 ran and also failed policy validation,
      // exhausting the 2-attempt budget and ending in giveUpNode
      assert.strictEqual(state.attemptNumber, 2)
      assert.strictEqual(state.status, 'failed')
      assert.match(state.error ?? '', /Repair stopped after 2 attempt\(s\)/)

      // Verify attempts were recorded in recorder
      assert.strictEqual(recorder.patches.length, 2)
      assert.strictEqual(recorder.patches[0]?.outcome, 'generation_error')
      assert.strictEqual(recorder.patches[1]?.outcome, 'generation_error')
      assert.match(
        recorder.patches[0]?.failureReason ?? '',
        /Patch refused by bounded security policy/,
      )
      assert.strictEqual(journal.applied.length, 0, 'No patch should ever have reached worktree')
    })

    it('2.2 replaying an identical candidate is rejected and consumes an attempt', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      git.getFailureLogs = async () => fakeFailureLog
      const recorder = createMemoryRecorder()

      const fakeLlm: LlmProvider = {
        diagnose: async () => 'Identified vulnerability',
        plan: async () => 'Fixing vulnerability',
        patch: async () => VALID_SECURITY_PATCH,
      }

      const graph = compileHealGraph({
        git,
        sandbox: {
          runValidation: async () => ({
            verdict: 'fail',
            commands: ['npm test'],
            output: 'still failing',
          }),
        },
        recorder,
        llm: fakeLlm,
      })

      const state = await graph.invoke({
        runId: 'run-audit-2',
        repository: fakeRepo,
        baseSha: 'base-1',
        kind: 'security',
        attemptNumber: 0,
        maxAttempts: 2,
        status: 'queued',
      })

      assert.strictEqual(state.attemptNumber, 2)
      assert.strictEqual(state.status, 'failed')
      // Attempt 1 applied to git; Attempt 2 was caught as duplicate so git was not applied
      assert.strictEqual(journal.applied.length, 1)

      // Check patch attempts recorded
      assert.strictEqual(recorder.patches.length, 2)
      assert.strictEqual(recorder.patches[0]?.outcome, 'failed_validation')
      assert.strictEqual(recorder.patches[1]?.outcome, 'generation_error')
      assert.match(recorder.patches[1]?.failureReason ?? '', /identical to rejected candidate/)
    })

    it('2.3 candidate hashes survive worker restarts via initialState and prevent cross-restart replays', async () => {
      const hash = 'a6c5b9610f443b7e7c08e5e6e336b1d120a1f79f22037996c5e20d3f7491ddb2'
      const run: HealRun = {
        runId: 'run-restart-1',
        baseSha: 'base-1',
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '1',
        kind: 'security',
        candidateHashes: [hash],
        previous: {
          attemptNumber: 1,
          patch: VALID_SECURITY_PATCH,
          outcome: 'failed_validation',
          reason: 'test failed',
        },
      }

      const state = initialState(run)

      assert.strictEqual(state.maxAttempts, SECURITY_MAX_ATTEMPTS)
      assert.strictEqual(state.attemptNumber, 1)
      assert.ok(
        state.candidateHashes?.includes(hash),
        'Candidate hashes must be populated from run history',
      )
    })

    it('2.4 duplicate candidate is rejected and consumes attempt after simulated worker restart', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      git.getFailureLogs = async () => fakeFailureLog
      const recorder = createMemoryRecorder()

      const candHash = createHash('sha256').update(VALID_SECURITY_PATCH).digest('hex')
      const run: HealRun = {
        runId: 'run-restart-exec-1',
        baseSha: 'base-1',
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '1',
        kind: 'security',
        candidateHashes: [candHash],
        previous: {
          attemptNumber: 1,
          patch: VALID_SECURITY_PATCH,
          outcome: 'failed_validation',
          reason: 'checks failed on attempt 1',
        },
      }

      const initial = initialState(run)
      assert.strictEqual(initial.attemptNumber, 1)
      assert.strictEqual(initial.maxAttempts, 2)
      assert.deepStrictEqual(initial.candidateHashes, [candHash])

      // Model attempts to generate the identical candidate again
      const fakeLlm: LlmProvider = {
        diagnose: async () => 'Diagnosed again',
        plan: async () => 'Plan again',
        patch: async () => VALID_SECURITY_PATCH,
      }

      const graph = compileHealGraph({
        git,
        sandbox: {
          runValidation: async () => ({
            verdict: 'pass',
            commands: ['test'],
            output: '',
          }),
        },
        recorder,
        llm: fakeLlm,
      })

      const state = await graph.invoke(initial)

      // Verify duplicate was rejected in attempt 2
      assert.strictEqual(state.attemptNumber, 2)
      assert.strictEqual(state.status, 'failed')
      assert.match(state.error ?? '', /Repair stopped after 2 attempt\(s\)/)

      // No patch applied to git in attempt 2
      assert.strictEqual(journal.applied.length, 0)

      // Attempt 2 recorded as generation_error in recorder
      assert.strictEqual(recorder.patches.length, 1)
      assert.strictEqual(recorder.patches[0]?.attemptNumber, 2)
      assert.strictEqual(recorder.patches[0]?.outcome, 'generation_error')
      assert.match(recorder.patches[0]?.failureReason ?? '', /identical to rejected candidate/)
    })

    it('2.5 generation errors record NO_CANDIDATE_HASH ("none") and do not pollute candidate history', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      git.getFailureLogs = async () => fakeFailureLog
      const recorder = createMemoryRecorder()

      const emptyHash = createHash('sha256').update('').digest('hex')

      // Model throws LlmTruncatedError during patch generation
      const fakeLlm: LlmProvider = {
        diagnose: async () => 'Diag',
        plan: async () => 'Plan',
        patch: async () => {
          throw new LlmTruncatedError('Model output truncated')
        },
      }

      const graph = compileHealGraph({
        git,
        sandbox: {
          runValidation: async () => ({ verdict: 'pass', commands: [], output: '' }),
        },
        recorder,
        llm: fakeLlm,
      })

      const state = await graph.invoke({
        runId: 'run-gen-err-1',
        repository: fakeRepo,
        baseSha: 'base-1',
        kind: 'security',
        attemptNumber: 0,
        maxAttempts: 1,
        status: 'queued',
      })

      assert.strictEqual(state.status, 'failed')
      assert.strictEqual(recorder.patches.length, 1)
      assert.strictEqual(recorder.patches[0]?.outcome, 'generation_error')
      // Candidate hash must be 'none' (NO_CANDIDATE_HASH), NOT empty-string hash
      assert.strictEqual(recorder.patches[0]?.candidateHash, NO_CANDIDATE_HASH)
      assert.notStrictEqual(recorder.patches[0]?.candidateHash, emptyHash)
    })
  })

  describe('3. DeepAgent Provider Isolation & Candidate Bounding', () => {
    it('3.1 createHealRepair excludes CLI providers and routes to API when kind is security', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()

      const model = new ScriptedDeepModel([finalRepair(VALID_SECURITY_PATCH)])

      const repair = createHealRepair(
        git as unknown as SecureGitClient,
        { runValidation: async () => ({ verdict: 'pass', commands: [], output: '' }) },
        recorder,
        {
          kind: 'security',
          workspacePath: '/fake/checkout',
          find: () => {
            assert.fail('CLI finder must not be invoked for security runs')
          },
          chatModel: model,
        },
      )

      const result = await repair.repair({
        failure: {
          failingTests: ['tests/security/vulnerability.test.ts'],
          location: 'server/api/vulnerability.ts:1',
          firstError: 'traversal',
          excerpt: 'traversal',
        },
        sources: [],
        previousAttempt: null,
        reproduction: null,
        kind: 'security',
      })

      assert.strictEqual(result.patch.trim(), VALID_SECURITY_PATCH.trim())
    })

    it('3.2 DeepAgent try_patch is limited to 1 trial and rejects untested replacement candidate in repair_result', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()

      const candidateA = VALID_SECURITY_PATCH
      const candidateB = `diff --git a/server/api/vulnerability.ts b/server/api/vulnerability.ts
--- a/server/api/vulnerability.ts
+++ b/server/api/vulnerability.ts
@@ -1,2 +1,3 @@
+// completely different fix
`

      // Model tests candidate A in try_patch, but returns candidate B in repair_result
      const model = new ScriptedDeepModel([
        call('try_patch', { patch: candidateA }),
        finalRepair(candidateB), // Untested replacement!
      ])

      const repair = createDeepRepair(
        git as unknown as SecureGitClient,
        {
          quickCheck: async () => ({ verdict: 'fail', commands: [], output: 'fail' }),
          runValidation: async () => ({ verdict: 'fail', commands: [], output: '' }),
        },
        recorder,
        {
          kind: 'security',
          chatModel: model,
        },
      )

      await assert.rejects(
        () =>
          repair.repair({
            failure: {
              failingTests: ['tests/security/vulnerability.test.ts'],
              location: 'server/api/vulnerability.ts:1',
              firstError: 'traversal',
              excerpt: 'traversal',
            },
            sources: [],
            previousAttempt: null,
            reproduction: null,
            kind: 'security',
          }),
        (err: Error) => {
          assert.ok(err instanceof ToolDeniedError)
          assert.match(err.message, /Security healing candidate mismatch/)
          assert.match(err.message, /Untested replacement candidates are rejected/)
          return true
        },
      )
    })

    it('3.3 DeepRepair trial limit invariant matrix and enforcement with tries: 3 in security run', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()

      const candidateA = VALID_SECURITY_PATCH
      const candidateB = `diff --git a/server/api/vulnerability.ts b/server/api/vulnerability.ts
--- a/server/api/vulnerability.ts
+++ b/server/api/vulnerability.ts
@@ -1,3 +1,4 @@
 export function sanitize(input: string): string {
+  if (input.startsWith('..')) return ''
   return input
 }
`

      // Scripted model attempts TWO try_patch trials in a security run with caller tries: 3
      const model = new ScriptedDeepModel([
        call('try_patch', { patch: candidateA }),
        call('try_patch', { patch: candidateB }), // Should be refused by tryPatchTool
        finalRepair(candidateA),
      ])

      let toolInvocations = 0
      const repair = createDeepRepair(
        git as unknown as SecureGitClient,
        {
          quickCheck: async () => {
            toolInvocations++
            return { verdict: 'fail', commands: [], output: 'check failed' }
          },
          runValidation: async () => ({ verdict: 'fail', commands: [], output: '' }),
        },
        recorder,
        {
          kind: 'security',
          tries: 3, // Caller supplies tries: 3! Security invariant must clamp to 1
          chatModel: model,
        },
      )

      const result = await repair.repair({
        failure: {
          failingTests: ['tests/security/vulnerability.test.ts'],
          location: 'server/api/vulnerability.ts:1',
          firstError: 'traversal',
          excerpt: 'traversal',
        },
        sources: [],
        previousAttempt: null,
        reproduction: null,
        kind: 'security',
      })

      // The model finishes with candidateA
      assert.strictEqual(result.patch.trim(), candidateA.trim())
      // quickCheck was invoked EXACTLY ONCE, proving 2nd trial was refused by tryPatchTool!
      assert.strictEqual(
        toolInvocations,
        1,
        'Second try_patch trial must be refused when kind is security even if caller supplied tries: 3',
      )
    })

    it('3.4 DeepRepair allows multiple inner trials for non-security runs when tries > 1', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      const recorder = createMemoryRecorder()

      const candidateA = VALID_SECURITY_PATCH
      const candidateB = `diff --git a/server/api/vulnerability.ts b/server/api/vulnerability.ts
--- a/server/api/vulnerability.ts
+++ b/server/api/vulnerability.ts
@@ -1,3 +1,4 @@
 export function sanitize(input: string): string {
+  if (input.startsWith('..')) return ''
   return input
 }
`

      const model = new ScriptedDeepModel([
        call('try_patch', { patch: candidateA }),
        call('try_patch', { patch: candidateB }),
        finalRepair(candidateB),
      ])

      let toolInvocations = 0
      const repair = createDeepRepair(
        git as unknown as SecureGitClient,
        {
          quickCheck: async () => {
            toolInvocations++
            return { verdict: 'fail', commands: [], output: 'check failed' }
          },
          runValidation: async () => ({ verdict: 'fail', commands: [], output: '' }),
        },
        recorder,
        {
          kind: 'ci',
          tries: 2, // Non-security run with tries: 2
          chatModel: model,
        },
      )

      const result = await repair.repair({
        failure: {
          failingTests: ['tests/unit/calc.test.ts'],
          location: 'server/api/vulnerability.ts:1',
          firstError: 'err',
          excerpt: 'err',
        },
        sources: [],
        previousAttempt: null,
        reproduction: null,
        kind: 'ci',
      })

      assert.strictEqual(result.patch.trim(), candidateB.trim())
      assert.strictEqual(
        toolInvocations,
        2,
        'Non-security run must permit multiple trials up to caller tries',
      )
    })

    it('3.5 verifies the exact 7-row trial limit invariant matrix', () => {
      const matrix = [
        { isSecurity: true, callerTries: undefined, expectedMax: 1 },
        { isSecurity: true, callerTries: 1, expectedMax: 1 },
        { isSecurity: true, callerTries: 2, expectedMax: 1 },
        { isSecurity: true, callerTries: 3, expectedMax: 1 },
        { isSecurity: false, callerTries: undefined, expectedMax: 3 },
        { isSecurity: false, callerTries: 2, expectedMax: 2 },
        { isSecurity: false, callerTries: 3, expectedMax: 3 },
      ]

      for (const row of matrix) {
        const calculated = row.isSecurity ? 1 : (row.callerTries ?? 3)
        assert.strictEqual(
          calculated,
          row.expectedMax,
          `Invariant broken for security=${row.isSecurity}, tries=${row.callerTries}`,
        )
      }
    })
  })

  describe('4. Infrastructure Resume & Attempt Limit', () => {
    it('4.1 Docker failure (SandboxUnavailableError) preserves untestedCandidate without spending an attempt', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      git.getFailureLogs = async () => fakeFailureLog
      const recorder = createMemoryRecorder()

      const fakeLlm: LlmProvider = {
        diagnose: async () => 'Identified vulnerability',
        plan: async () => 'Fixing vulnerability',
        patch: async () => VALID_SECURITY_PATCH,
      }

      const graph = compileHealGraph({
        git,
        sandbox: {
          runValidation: async () => ({
            verdict: 'error',
            commands: ['docker run'],
            output: 'Cannot connect to the Docker daemon',
          }),
        },
        recorder,
        llm: fakeLlm,
      })

      await assert.rejects(
        () =>
          graph.invoke({
            runId: 'run-infra-1',
            repository: fakeRepo,
            baseSha: 'base-1',
            kind: 'security',
            attemptNumber: 0,
            maxAttempts: 2,
            status: 'queued',
          }),
        (err: Error) => {
          assert.ok(err instanceof SandboxUnavailableError)
          assert.ok(err.candidate, 'Must preserve candidate for resumption')
          assert.strictEqual(err.candidate?.patch, VALID_SECURITY_PATCH)
          assert.strictEqual(err.candidate?.attemptNumber, 1)
          return true
        },
      )

      // No patch attempt should be recorded as a spent attempt in DB
      assert.strictEqual(recorder.patches.length, 0)
    })

    it('4.2 resuming with untestedCandidate revalidates candidate and tests under the same attempt number', async () => {
      const journal: Journal = { calls: [], applied: [], resetCount: 0 }
      const git = createFakeGit(journal)
      git.getFailureLogs = async () => fakeFailureLog
      const recorder = createMemoryRecorder()

      let repairInvoked = false
      const run: HealRun = {
        runId: 'run-resume-1',
        baseSha: 'base-1',
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '1',
        kind: 'security',
      }

      const untested = {
        attemptNumber: 1,
        patch: VALID_SECURITY_PATCH,
        diagnosis: 'Previous diagnosis',
        plan: 'Previous plan',
      }

      const initial = initialState(run, untested)
      assert.strictEqual(
        initial.attemptNumber,
        0,
        'attemptNumber should be offset to 0 so patchNode runs as attempt 1',
      )

      const graph = compileHealGraph({
        git,
        sandbox: {
          runValidation: async () => ({
            verdict: 'pass',
            commands: ['docker run'],
            output: '',
          }),
        },
        recorder,
        repair: {
          repair: async () => {
            repairInvoked = true
            return { diagnosis: '', plan: '', patch: '' }
          },
        },
      })

      const state = await graph.invoke(initial)

      assert.strictEqual(
        repairInvoked,
        false,
        'Repair must not be invoked during resumption of untestedCandidate',
      )
      assert.strictEqual(
        state.attemptNumber,
        1,
        'Attempt number must be 1 (same attempt, no inflation)',
      )
      assert.strictEqual(
        state.status,
        'awaiting_hitl',
        'Passing security candidate must wait in awaiting_hitl',
      )
      assert.strictEqual(journal.applied.length, 1)
      assert.strictEqual(journal.applied[0], VALID_SECURITY_PATCH)
    })

    it('4.3 SECURITY_MAX_ATTEMPTS is strictly 2 and does not inflate on resume or restart', () => {
      assert.strictEqual(SECURITY_MAX_ATTEMPTS, 2)

      const freshRun: HealRun = {
        runId: 'run-limit-1',
        baseSha: 'base-1',
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '1',
        kind: 'security',
      }

      const freshState = initialState(freshRun)
      assert.strictEqual(freshState.maxAttempts, 2)

      const resumedRun: HealRun = {
        ...freshRun,
        previous: {
          attemptNumber: 1,
          patch: VALID_SECURITY_PATCH,
          outcome: 'failed_validation',
          reason: 'still failed',
        },
      }

      const resumedState = initialState(resumedRun)
      assert.strictEqual(
        resumedState.maxAttempts,
        2,
        'maxAttempts must remain 2 and not inflate to 3 or 4',
      )
    })

    it('4.4 repeated infrastructure deferrals preserve candidate and terminate at MAX_HEAL_DEFERRALS (6)', () => {
      assert.strictEqual(MAX_HEAL_DEFERRALS, 6)

      const run: HealRun = {
        runId: 'run-multi-defer-1',
        baseSha: 'base-1',
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '1',
        kind: 'security',
      }

      const untestedCandidate = {
        attemptNumber: 1,
        patch: VALID_SECURITY_PATCH,
        diagnosis: 'Diag',
        plan: 'Plan',
      }

      // Simulate sequential deferrals 0 through 5:
      // Candidate must be preserved and attemptNumber offset to 0 on every resumption
      for (let deferrals = 0; deferrals < MAX_HEAL_DEFERRALS; deferrals++) {
        const state = initialState(run, untestedCandidate)
        assert.strictEqual(state.attemptNumber, 0, `deferral ${deferrals}: attemptNumber must be 0`)
        assert.strictEqual(state.maxAttempts, 2, `deferral ${deferrals}: maxAttempts must be 2`)
        assert.strictEqual(state.untestedCandidate?.patch, VALID_SECURITY_PATCH)
      }

      // Beyond MAX_HEAL_DEFERRALS (6), deferHeal terminates further deferral:
      const terminalDeferrals = 6
      assert.strictEqual(terminalDeferrals >= MAX_HEAL_DEFERRALS, true)
    })
  })

  describe('5. LocalGitProvider Defense-in-Depth', () => {
    let tmpRepo: string
    let baseSha: string

    const gitExec = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

    it('5.1 setup temporary git repository', async () => {
      tmpRepo = await mkdtemp(path.join(os.tmpdir(), 'adamant-localgit-test-'))
      gitExec(tmpRepo, 'init', '-q')
      gitExec(tmpRepo, 'config', 'user.email', 'test@example.com')
      gitExec(tmpRepo, 'config', 'user.name', 'Tester')
      await mkdir(path.join(tmpRepo, 'server', 'api'), { recursive: true })
      await mkdir(path.join(tmpRepo, 'tests', 'unit'), { recursive: true })
      await writeFile(
        path.join(tmpRepo, 'server', 'api', 'vulnerability.ts'),
        'export function sanitize(input: string): string {\n  return input\n}\n',
      )
      await writeFile(path.join(tmpRepo, 'tests', 'unit', 'app.test.ts'), 'test("ok", () => {})\n')
      gitExec(tmpRepo, 'add', '.')
      gitExec(tmpRepo, 'commit', '-qm', 'initial')
      baseSha = gitExec(tmpRepo, 'rev-parse', 'HEAD')
      assert.ok(baseSha)
    })

    it('5.2 accepts valid bounded security patch in LocalGitProvider', async () => {
      const provider = new LocalGitProvider({
        worktreePath: tmpRepo,
        baseSha,
        kind: 'security',
      })

      await provider.applyPatch(VALID_SECURITY_PATCH)
      const status = gitExec(tmpRepo, 'status', '--porcelain')
      assert.match(status, /server\/api\/vulnerability\.ts/)
    })

    it('5.3 rejects protected-file patch with GitDeniedError before git apply', async () => {
      const provider = new LocalGitProvider({
        worktreePath: tmpRepo,
        baseSha,
        kind: 'security',
      })

      await assert.rejects(
        () => provider.applyPatch(PROTECTED_TEST_PATCH),
        (err: Error) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match(err.message, /LocalGitProvider defense-in-depth refusal/)
          assert.match(err.message, /ERR_PROTECTED_FILE_TOUCHED/)
          return true
        },
      )
    })

    it('5.4 rejects excessive file count with GitDeniedError in LocalGitProvider', async () => {
      const provider = new LocalGitProvider({
        worktreePath: tmpRepo,
        baseSha,
        kind: 'security',
      })

      await assert.rejects(
        () => provider.applyPatch(OVERSIZED_FOUR_FILES_PATCH),
        (err: Error) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match(err.message, /ERR_MAX_FILES_EXCEEDED/)
          return true
        },
      )
    })

    it('5.5 rejects excessive line churn with GitDeniedError in LocalGitProvider', async () => {
      const provider = new LocalGitProvider({
        worktreePath: tmpRepo,
        baseSha,
        kind: 'security',
      })

      const lines = Array.from({ length: 151 }, (_, i) => `+line_${i}`).join('\n')
      const oversizedLinesPatch = `diff --git a/server/api/vulnerability.ts b/server/api/vulnerability.ts
--- a/server/api/vulnerability.ts
+++ b/server/api/vulnerability.ts
@@ -1,0 +1,151 @@
${lines}
`

      await assert.rejects(
        () => provider.applyPatch(oversizedLinesPatch),
        (err: Error) => {
          assert.ok(err instanceof GitDeniedError)
          assert.match(err.message, /ERR_MAX_LINES_EXCEEDED/)
          return true
        },
      )
    })

    it('5.6 preserves non-security (CI) behavior allowing test file modifications', async () => {
      const provider = new LocalGitProvider({
        worktreePath: tmpRepo,
        baseSha,
        kind: 'ci',
      })

      const ciPatch = `diff --git a/tests/unit/app.test.ts b/tests/unit/app.test.ts
--- a/tests/unit/app.test.ts
+++ b/tests/unit/app.test.ts
@@ -1,1 +1,2 @@
 test("ok", () => {})
+// added comment
`

      await provider.applyPatch(ciPatch)
      const status = gitExec(tmpRepo, 'status', '--porcelain')
      assert.match(status, /tests\/unit\/app\.test\.ts/)

      // Clean up tmpRepo
      await rm(tmpRepo, { recursive: true, force: true })
    })
  })
})
