import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider } from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { SecureGitClient, ToolDeniedError } from '../../server/agent/tools.ts'
import { createGitHubGitProvider } from '../../server/worker/git-provider.ts'
import { type GitWorkspace } from '../../server/worker/git.ts'
import { type GitHubClient } from '../../server/worker/github.ts'
import { initialState, SECURITY_MAX_ATTEMPTS } from '../../server/worker/index.ts'
import { type HealRun } from '../../server/worker/runs.ts'

const MANIFEST_PATCH = `diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -1,5 +1,5 @@
 {
   "dependencies": {
-    "lodash": "4.17.20"
+    "lodash": "4.17.21"
   }
 }
`

const SHA = '1111111111111111111111111111111111111111'

const vulnerabilityRepair = {
  findingId: 'finding-1',
  packageName: 'lodash',
  installedVersion: '4.17.20',
  fixedVersion: '4.17.21',
  advisoryId: 'GHSA-p6mc-m468-83gw',
  cveAliases: [],
  severity: 'high' as const,
  targetBranch: 'main',
  targetSha: SHA,
}

const baseRun: HealRun = {
  runId: 'run-1',
  baseSha: SHA,
  kind: 'ci',
  repositoryId: 'repo-1',
  owner: 'acme',
  name: 'app',
  defaultBranch: 'main',
  installationId: '1',
}

function fakeGit(applied: string[]): GitProvider {
  return {
    applyPatch: async (patch: string) => void applied.push(patch),
    resetToBase: async () => {},
    readFile: async (path: string) => ({
      path,
      text: '{"dependencies":{"lodash":"4.17.20"}}',
    }),
  } as unknown as GitProvider
}

describe('dependency upgrade repairs are not held to the source-code patch policy', () => {
  it('lets the gateway apply a manifest edit for a dependency repair', async () => {
    const applied: string[] = []
    const client = new SecureGitClient(fakeGit(applied), 'run-1', createMemoryRecorder(), {
      kind: 'security',
      dependencyRepair: true,
    })
    await client.applyPatch(MANIFEST_PATCH)
    assert.equal(applied.length, 1)
  })

  it('still refuses the same manifest edit for a code vulnerability repair', async () => {
    const applied: string[] = []
    const client = new SecureGitClient(fakeGit(applied), 'run-1', createMemoryRecorder(), {
      kind: 'security',
    })
    await assert.rejects(() => client.applyPatch(MANIFEST_PATCH), ToolDeniedError)
    assert.equal(applied.length, 0)
  })

  it('lets the GitHub provider write a manifest edit for a dependency repair', async () => {
    const applied: string[] = []
    const workspace = { applyPatch: async (p: string) => void applied.push(p) }
    const provider = createGitHubGitProvider(
      {
        runId: 'run-1',
        owner: 'acme',
        name: 'app',
        installationId: '1',
        baseSha: SHA,
        kind: 'security',
        vulnerabilityRepair,
      },
      workspace as unknown as GitWorkspace,
      {} as unknown as GitHubClient,
    )
    await provider.applyPatch(MANIFEST_PATCH)
    assert.equal(applied.length, 1)
  })

  it('keeps the GitHub provider refusal for a bare security run', async () => {
    const workspace = { applyPatch: async () => assert.fail('must not write') }
    const provider = createGitHubGitProvider(
      {
        runId: 'run-1',
        owner: 'acme',
        name: 'app',
        installationId: '1',
        baseSha: SHA,
        kind: 'security',
      },
      workspace as unknown as GitWorkspace,
      {} as unknown as GitHubClient,
    )
    await assert.rejects(() => provider.applyPatch(MANIFEST_PATCH))
  })

  it('marks a dependency repair in the graph state and leaves ordinary heals alone', () => {
    const dep = initialState({ ...baseRun, kind: 'security', vulnerabilityRepair })
    assert.equal(dep.dependencyRepair, true)
    assert.equal(dep.kind, 'security')

    const ci = initialState(baseRun)
    assert.equal(ci.dependencyRepair, false)
    assert.equal(ci.kind, 'ci')
    assert.equal(ci.maxAttempts, 2)

    const code = initialState({
      ...baseRun,
      kind: 'security',
      codeVulnerabilityRepair: {} as NonNullable<HealRun['codeVulnerabilityRepair']>,
    })
    assert.equal(code.dependencyRepair, false)
    assert.equal(code.maxAttempts, SECURITY_MAX_ATTEMPTS)
  })
})
