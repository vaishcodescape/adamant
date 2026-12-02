import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { graphStep } from '../../server/worker/index.ts'
import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'

const RUN_ID = '00000000-0000-0000-0000-0000000000bb'

const git = {
  fetch: async () => {},
  checkout: async () => {},
  applyPatch: async () => {},
  commit: async () => {},
  push: async () => 'f'.repeat(40),
  findPr: async () => null,
  openPr: async () => ({ number: 9, url: 'https://github.com/org/repo/pull/9' }),
  mergePr: async () => {},
  getFailureLogs: async () => 'failing test logs',
  readFile: async () => null,
  resetToBase: async () => {},
  listFiles: async () => [],
  search: async () => '',
  conflictStillActive: async () => false,
} as GitProvider

describe("a sandbox run's test counts", () => {
  it('are recorded on run.sandboxed from the summary the tests printed', async () => {
    const sandbox = {
      runValidation: async () => ({
        verdict: 'pass' as const,
        commands: ['npm test'],
        output:
          'ok 1 - applyDiscount\n1..1\n# tests 2\n# suites 1\n# pass 2\n# fail 0\n# skipped 0\n',
      }),
    } as SandboxProvider
    const recorder = createMemoryRecorder()

    await graphStep(
      { runId: RUN_ID },
      { logger: { info: () => {}, warn: () => {}, error: () => {} } },
      {
        loadRun: async () => ({
          runId: RUN_ID,
          baseSha: 'b'.repeat(40),
          repositoryId: 'repo-1',
          owner: 'org',
          name: 'repo',
          defaultBranch: 'main',
          installationId: '123',
          execution: 'worker',
        }),
        markRunning: async () => true,
        markFinished: async () => {},
        createTools: () => ({ git, sandbox, recorder }),
        repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
      },
    )

    const sandboxed = recorder.audits.find((event) => event.eventType === 'run.sandboxed')
    assert.equal(sandboxed?.payload.verdict, 'pass')
    assert.equal(sandboxed?.payload.total, 2)
    assert.equal(sandboxed?.payload.passed, 2)
    assert.equal(sandboxed?.payload.failed, 0)
    assert.equal(sandboxed?.payload.skipped, 0)
  })
})
