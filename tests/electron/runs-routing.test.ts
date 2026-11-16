import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  type CreateRunRequest,
  type RunSummary,
} from '../../packages/desktop-contract/src/index.ts'
import { createdRun, runDetail } from '../../apps/desktop/src/main/validate.mts'

describe('Electron Runs IPC Routing', () => {
  it('correctly models and validates local vs worker execution requests', () => {
    const workerReq: CreateRunRequest = {
      repositoryId: 'repo-1',
      sourceSha: 'a'.repeat(40),
      execution: 'worker',
      modelSettings: { provider: 'codex' },
    }
    assert.equal(workerReq.execution, 'worker')

    const localReq: CreateRunRequest = {
      repositoryId: 'repo-2',
      sourceSha: 'b'.repeat(40),
      execution: 'local',
      modelSettings: { provider: 'codex' },
      repoPath: '/path/to/repo',
    }
    assert.equal(localReq.execution, 'local')
    assert.equal(localReq.repoPath, '/path/to/repo')
  })

  it('preserves execution field in RunSummary responses from validate.mts', () => {
    const rawLocal = {
      run: {
        id: 'run-123',
        repositoryId: 'repo-1',
        sourceSha: 'a'.repeat(40),
        targetBranch: 'main',
        status: 'awaiting_hitl',
        execution: 'local',
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }
    const summary = createdRun(rawLocal)
    assert.equal(summary.execution, 'local')

    const rawWorker = {
      run: {
        id: 'run-456',
        repositoryId: 'repo-1',
        sourceSha: 'a'.repeat(40),
        targetBranch: 'main',
        status: 'running',
        execution: 'worker',
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }
    const workerSummary = createdRun(rawWorker)
    assert.equal(workerSummary.execution, 'worker')

    const detail = runDetail({
      run: rawLocal.run,
      auditEvents: [],
      sandboxResults: [],
      prPublication: null,
      latestPatch: null,
    })
    assert.equal(detail.run.execution, 'local')
  })

  it('simulates RunsCreate with local execution and RunsStop abort flow', async () => {
    // Model the active local runs map and IPC routing behavior from apps/desktop/src/main/ipc/runs.ts
    const activeLocalRuns = new Map<string, AbortController>()
    const stoppedRuns: string[] = []
    const eventsEmitted: { id: string; type: string; data: Record<string, unknown> }[] = []

    const fakeApi = {
      createRun: async (input: CreateRunRequest): Promise<RunSummary> => ({
        id: `run-${Date.now()}`,
        repositoryId: input.repositoryId,
        sourceSha: input.sourceSha,
        targetBranch: 'main',
        status: input.execution === 'local' ? 'awaiting_hitl' : 'running',
        ...(input.execution ? { execution: input.execution } : {}),
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      stopRun: async (id: string): Promise<RunSummary> => {
        stoppedRuns.push(id)
        return {
          id,
          repositoryId: 'repo-1',
          sourceSha: 'a'.repeat(40),
          targetBranch: 'main',
          status: 'aborted',
          version: 2,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
      },
    }

    // Simulate RunsCreate IPC handler
    async function handleRunsCreate(request: CreateRunRequest) {
      const run = await fakeApi.createRun(request)

      if (request.execution === 'local') {
        const controller = new AbortController()
        activeLocalRuns.set(run.id, controller)

        // Mock background runner execution wired to controller.signal
        void (async () => {
          try {
            await new Promise<void>((resolve, reject) => {
              if (controller.signal.aborted) {
                return reject(new Error('aborted'))
              }
              const onAbort = () => reject(new Error('aborted'))
              controller.signal.addEventListener('abort', onAbort, { once: true })
              // Wait or complete
              setTimeout(() => {
                controller.signal.removeEventListener('abort', onAbort)
                resolve()
              }, 100)
            })
            eventsEmitted.push({ id: run.id, type: 'run.completed', data: {} })
          } catch {
            eventsEmitted.push({ id: run.id, type: 'run.aborted', data: {} })
          } finally {
            activeLocalRuns.delete(run.id)
          }
        })()
      }

      return run
    }

    // Simulate RunsStop IPC handler
    async function handleRunsStop(id: string) {
      const localController = activeLocalRuns.get(id)
      if (localController) {
        localController.abort()
        activeLocalRuns.delete(id)
      }
      return fakeApi.stopRun(id)
    }

    // 1. Create a worker run -> no entry in activeLocalRuns
    const workerRun = await handleRunsCreate({
      repositoryId: 'repo-worker',
      sourceSha: '1'.repeat(40),
      execution: 'worker',
    })
    assert.equal(workerRun.execution, 'worker')
    assert.equal(activeLocalRuns.has(workerRun.id), false)

    // 2. Create a local run -> registered in activeLocalRuns
    const localRun = await handleRunsCreate({
      repositoryId: 'repo-local',
      sourceSha: '2'.repeat(40),
      execution: 'local',
      repoPath: '/tmp/repo',
    })
    assert.equal(localRun.execution, 'local')
    assert.equal(activeLocalRuns.has(localRun.id), true)

    // 3. Stop the local run -> aborts signal and invokes api.stopRun
    const stopResult = await handleRunsStop(localRun.id)
    assert.equal(stopResult.status, 'aborted')
    assert.equal(stoppedRuns.includes(localRun.id), true)
    assert.equal(activeLocalRuns.has(localRun.id), false)

    // Give background promise a turn to register abort event
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(eventsEmitted.some((e) => e.id === localRun.id && e.type === 'run.aborted'))
  })
})
