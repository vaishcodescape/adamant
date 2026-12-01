import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { graphStep } from '../../server/worker/index.ts'
import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'

const RUN_ID = '00000000-0000-0000-0000-0000000000cc'

const LOGS = [
  'not ok 1 - adds two numbers',
  '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 6 !== 5',
  '      at Object.<anonymous> (src/sum.ts:7:10)',
].join('\n')

function git(): GitProvider {
  return {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => 'f'.repeat(40),
    findPr: async () => null,
    openPr: async () => ({ number: 9, url: 'https://github.com/org/repo/pull/9' }),
    mergePr: async () => {},
    getFailureLogs: async () => LOGS,
    readFile: async () => null,
    resetToBase: async () => {},
    listFiles: async () => [],
    search: async () => '',
    conflictStillActive: async () => false,
  } as GitProvider
}

async function heal(sandbox: SandboxProvider) {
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
      createTools: () => ({ git: git(), sandbox, recorder }),
      repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
    },
  )
  return recorder
}

const passing = async () => ({ verdict: 'pass' as const, commands: ['npm test'], output: '' })

describe("a run's triage record", () => {
  it('is written for a repairable failure, from what retrieve parsed', async () => {
    const recorder = await heal({ runValidation: passing } as SandboxProvider)
    assert.deepEqual(recorder.triages, [
      {
        parsedError:
          'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 6 !== 5',
        filePath: 'src/sum.ts',
        lineNumber: 7,
        failingTests: ['adds two numbers'],
        category: 'repairable',
        reasonCode: 'log_only',
      },
    ])
  })

  it('says report_only when the failure does not reproduce on unchanged code', async () => {
    const recorder = await heal({
      runValidation: passing,
      reproduce: async () => ({ verdict: 'pass', commands: ['npm test'], output: '' }),
    } as SandboxProvider)
    assert.equal(recorder.triages[0]?.category, 'report_only')
    assert.equal(recorder.triages[0]?.reasonCode, 'not_reproduced')
  })
})
