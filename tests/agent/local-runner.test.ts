import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { LocalHealRunner } from '../../server/agent/local-runner.ts'
import { LocalRunRecorder } from '../../server/agent/local-recorder.ts'
import { LOCAL_RUNNER_EVENT_TYPES } from '@adamant/contract'
import { type SandboxOutcome, type SandboxProvider } from '../../server/agent/deps.ts'

import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

describe('LocalRunRecorder', () => {
  it('buffers events and syncs only the events the server accepts from a local runner', async () => {
    const syncedBatches: { eventType: string; payload: Record<string, unknown> }[][] = []
    const recorder = new LocalRunRecorder({
      runId: 'test-rec-1',
      syncFn: async (events) => {
        syncedBatches.push([...events])
      },
    })

    // Record various events
    await recorder.audit('run.retrieved', { baseSha: 'abc' })
    await recorder.audit('run.patching', { attempt: 1 })
    // Privileged event types (only VPS worker can record these)
    await recorder.audit('run.sandboxed', { verdict: 'pass' })
    await recorder.audit('run.merged', { prNumber: 1 })
    await recorder.audit('run.pr_opened', { prNumber: 1 })
    await recorder.audit('agent.step', { step: 1 })

    // All events are in local buffer
    assert.equal(recorder.bufferedAudits.length, 6)

    // Flush to API sync
    await recorder.flush()

    assert.equal(syncedBatches.length, 1)
    const synced = syncedBatches[0] ?? []
    assert.equal(synced.length, 1)
    const syncedTypes = synced.map((e) => e.eventType)
    assert.deepEqual(syncedTypes, ['run.patching'])

    // Everything sent is on the server's allowlist
    for (const type of syncedTypes) assert.ok(LOCAL_RUNNER_EVENT_TYPES.has(type))
  })
})

describe('LocalHealRunner', () => {
  it('fails early when Codex auth is not authenticated', async () => {
    const runner = new LocalHealRunner({
      checkAuth: async () => ({
        status: 'signed_out',
        reason: 'Codex CLI is not signed in. Run `codex login`.',
      }),
    })

    const root = await mkdtemp(path.join(os.tmpdir(), 'runner-test-'))
    try {
      git(root, 'init', '-q')
      const result = await runner.run({
        runId: 'run-auth-fail',
        repositoryId: 'repo-1',
        repoPath: root,
        sourceSha: 'a'.repeat(40),
      })

      assert.equal(result.status, 'failed')
      assert.ok(result.error?.includes('Local Codex unavailable (signed_out)'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('fails early when local sandbox is unavailable', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'runner-test-'))
    try {
      git(root, 'init', '-q')
      git(root, 'config', 'user.email', 'test@test.com')
      git(root, 'config', 'user.name', 'Test')
      await writeFile(path.join(root, 'README.md'), 'test')
      git(root, 'add', '.')
      git(root, 'commit', '-qm', 'initial')
      const sourceSha = git(root, 'rev-parse', 'HEAD')

      const runner = new LocalHealRunner({
        checkAuth: async () => ({ status: 'authenticated' }),
        createSandbox: () => ({
          runValidation: async () => ({ verdict: 'error', commands: [], output: 'engine down' }),
          unavailable: async () => 'Docker is not running',
          dispose: async () => {},
        }),
      })

      const result = await runner.run({
        runId: 'run-sandbox-fail',
        repositoryId: 'repo-1',
        repoPath: root,
        sourceSha,
      })

      assert.equal(result.status, 'failed')
      assert.ok(result.error?.includes('Sandbox is unavailable: Docker is not running'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('executes healing, validates candidate and publishes via publishLocal', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'runner-e2e-'))
    const repoPath = path.join(root, 'repo')
    const workspaceRoot = path.join(root, 'wt')

    try {
      await mkdir(repoPath)
      git(repoPath, 'init', '-q')
      git(repoPath, 'config', 'user.email', 'test@test.com')
      git(repoPath, 'config', 'user.name', 'Test')
      await writeFile(path.join(repoPath, 'index.js'), 'function add(a, b) { return a - b; }\n')
      git(repoPath, 'add', '.')
      git(repoPath, 'commit', '-qm', 'initial bug')
      const sourceSha = git(repoPath, 'rev-parse', 'HEAD')

      let publishedInput: {
        patch: string
        candidateHash: string
        diagnosis?: string
        plan?: string
      } | null = null
      const syncedEvents: string[] = []

      // Candidate patch that fixes the bug
      const validPatch =
        '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-function add(a, b) { return a - b; }\n+function add(a, b) { return a + b; }\n'

      const mockSandbox: SandboxProvider & { dispose(): Promise<void> } = {
        async unavailable() {
          return null
        },
        async runValidation(_input: {
          attemptNumber: number
          candidateHash: string
          focus?: readonly string[]
        }): Promise<SandboxOutcome> {
          return {
            verdict: 'pass',
            commands: ['npm test'],
            output: 'All tests passed',
          }
        },
        async dispose() {},
      }

      const runner = new LocalHealRunner({
        checkAuth: async () => ({ status: 'authenticated' }),
        createSandbox: () => mockSandbox,
        publishCandidate: async (_runId, input) => {
          publishedInput = input
        },
        syncEvents: async (_runId, events) => {
          for (const ev of events) syncedEvents.push(ev.eventType)
        },
        repairOptions: {
          chatModel: new ScriptedDeepModel([finalRepair(validPatch)]),
        },
      })

      const result = await runner.run({
        runId: 'run-success-123',
        repositoryId: 'repo-abc',
        repoPath,
        sourceSha,
        workspaceRoot,
        failureLogs: 'AssertionError: expected add(1, 2) to equal 3',
        modelSettings: {
          provider: 'codex',
        },
      })

      assert.equal(result.status, 'awaiting_hitl')
      assert.equal(result.patch, validPatch)
      assert.equal(result.candidateHash, createHash('sha256').update(validPatch).digest('hex'))

      // Confirm candidate was published to VPS publication API
      assert.ok(publishedInput !== null)
      const published = publishedInput as { patch: string; candidateHash: string }
      assert.equal(published.patch, validPatch)
      assert.equal(published.candidateHash, result.candidateHash)

      // Confirm unprivileged events were synced
      assert.ok(syncedEvents.includes('run.patching'))

      // Ensure worktree directory was cleaned up after run
      await assert.rejects(async () => {
        git(path.join(workspaceRoot, 'run-success-123'), 'status')
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('handles AbortSignal cancellation and cleans up worktree', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'runner-abort-'))
    const repoPath = path.join(root, 'repo')
    const workspaceRoot = path.join(root, 'wt')

    try {
      await mkdir(repoPath)
      git(repoPath, 'init', '-q')
      git(repoPath, 'config', 'user.email', 'test@test.com')
      git(repoPath, 'config', 'user.name', 'Test')
      await writeFile(path.join(repoPath, 'index.js'), 'function test() {}\n')
      git(repoPath, 'add', '.')
      git(repoPath, 'commit', '-qm', 'initial')
      const sourceSha = git(repoPath, 'rev-parse', 'HEAD')

      const controller = new AbortController()

      const mockSandbox: SandboxProvider & { dispose(): Promise<void> } = {
        async unavailable() {
          return null
        },
        async runValidation(): Promise<SandboxOutcome> {
          return { verdict: 'pass', commands: [], output: '' }
        },
        async dispose() {},
      }

      const runner = new LocalHealRunner({
        checkAuth: async () => ({ status: 'authenticated' }),
        createSandbox: () => mockSandbox,
        onProgress: () => {
          // Abort on first progress event
          controller.abort()
        },
      })

      // Abort immediately before or during start
      controller.abort()

      const result = await runner.run({
        runId: 'run-abort-123',
        repositoryId: 'repo-abc',
        repoPath,
        sourceSha,
        workspaceRoot,
        signal: controller.signal,
      })

      assert.equal(result.status, 'failed')
      assert.ok(result.error?.includes('aborted'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('preserves candidate patch when publication fails', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'runner-pubfail-'))
    const repoPath = path.join(root, 'repo')
    const workspaceRoot = path.join(root, 'wt')

    try {
      await mkdir(repoPath)
      git(repoPath, 'init', '-q')
      git(repoPath, 'config', 'user.email', 'test@test.com')
      git(repoPath, 'config', 'user.name', 'Test')
      await writeFile(path.join(repoPath, 'index.js'), 'function add(a, b) { return a - b; }\n')
      git(repoPath, 'add', '.')
      git(repoPath, 'commit', '-qm', 'initial bug')
      const sourceSha = git(repoPath, 'rev-parse', 'HEAD')

      const validPatch =
        '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-function add(a, b) { return a - b; }\n+function add(a, b) { return a + b; }\n'

      const mockSandbox: SandboxProvider & { dispose(): Promise<void> } = {
        async unavailable() {
          return null
        },
        async runValidation(): Promise<SandboxOutcome> {
          return {
            verdict: 'pass',
            commands: ['npm test'],
            output: 'All tests passed',
          }
        },
        async reproduce() {
          return { verdict: 'fail', output: 'reproduction output confirms failure', commands: [] }
        },
        async dispose() {},
      }

      const runner = new LocalHealRunner({
        checkAuth: async () => ({ status: 'authenticated' }),
        createSandbox: () => mockSandbox,
        publishCandidate: async () => {
          throw new Error('VPS network unreachable')
        },
        repairOptions: {
          chatModel: new ScriptedDeepModel([finalRepair(validPatch)]),
        },
      })

      const result = await runner.run({
        runId: 'run-pubfail-123',
        repositoryId: 'repo-abc',
        repoPath,
        sourceSha,
        workspaceRoot,
        failureLogs: 'AssertionError: test failed',
      })

      // Confirms status is failed but patch and candidateHash are preserved!
      assert.equal(result.status, 'failed')
      assert.equal(result.patch, validPatch)
      assert.equal(result.candidateHash, createHash('sha256').update(validPatch).digest('hex'))
      assert.ok(result.error?.includes('VPS network unreachable'))

      // The full execution context must survive publish failure so callers can
      // surface diagnostics, plan, and validation output to the user.
      assert.equal(result.diagnostics, 'The implementation subtracts at src/sum.ts:2.')
      assert.equal(result.plan, 'Use addition and preserve the existing tests.')
      assert.deepEqual(result.sandboxResult, {
        verdict: 'pass',
        commands: ['npm test'],
      })
      assert.equal(result.attemptNumber, 1)
      assert.ok(result.reproduction?.includes('reproduction output'))
      assert.ok(result.failure?.firstError?.includes('AssertionError: test failed'))

      // Worktree should still be cleaned up
      await assert.rejects(async () => {
        git(path.join(workspaceRoot, 'run-pubfail-123'), 'status')
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
