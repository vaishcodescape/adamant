import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { VulnerabilityRepairSchema, type VulnerabilityRepair } from '@adamant/contract'
import { isVulnerablePackageInWorkspace, upgradeDependency } from '../../server/security/upgrade.ts'
import { buildPrBody, buildPrTitle } from '../../server/agent/pr.ts'
import { createGitHubGitProvider } from '../../server/worker/git-provider.ts'
import { initialState } from '../../server/worker/index.ts'
import {
  syncGithub,
  type SyncGitHub,
  type SyncStore,
  type VulnerabilityCandidate,
} from '../../server/worker/sync.ts'
import { type GitWorkspace } from '../../server/worker/git.ts'
import { type GitHubClient } from '../../server/worker/github.ts'
import { type QueuedRunInput } from '../../server/api/services/webhookStore.ts'

describe('Vulnerability heal pipeline: Step 3.4', () => {
  it('validates VulnerabilityRepairSchema strictly', () => {
    const valid: VulnerabilityRepair = {
      findingId: 'finding-123',
      packageName: 'lodash',
      installedVersion: '4.17.20',
      fixedVersion: '4.17.21',
      advisoryId: 'GHSA-p6mc-m468-83gw',
      cveAliases: ['CVE-2021-23337'],
      severity: 'high',
      targetBranch: 'main',
      targetSha: '1111111111111111111111111111111111111111',
    }

    assert.doesNotThrow(() => VulnerabilityRepairSchema.parse(valid))

    assert.throws(
      () =>
        VulnerabilityRepairSchema.parse({
          ...valid,
          targetSha: 'invalid-sha',
        }),
      /targetSha/,
    )
  })

  it('creates unified diff and updates npm lockfile accurately', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-vuln-npm-'))
    try {
      const originalLock = JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': {
              dependencies: { lodash: '4.17.20' },
            },
            'node_modules/lodash': {
              version: '4.17.20',
            },
          },
        },
        null,
        2,
      )

      await fs.writeFile(path.join(tmpDir, 'package-lock.json'), `${originalLock}\n`, 'utf8')

      // Check vulnerable
      const isVulnBefore = await isVulnerablePackageInWorkspace(tmpDir, 'lodash', '4.17.20')
      assert.equal(isVulnBefore, true)

      // Run upgrade
      const result = await upgradeDependency({
        workspacePath: tmpDir,
        packageName: 'lodash',
        targetVersion: '4.17.21',
      })

      assert.equal(result.packageManager, 'npm')
      assert.ok(result.diff.includes('-      "version": "4.17.20"'))
      assert.ok(result.diff.includes('+      "version": "4.17.21"'))

      // Check no longer vulnerable
      const isVulnAfter = await isVulnerablePackageInWorkspace(tmpDir, 'lodash', '4.17.20')
      assert.equal(isVulnAfter, false)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('creates unified diff and updates pnpm lockfile accurately', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-vuln-pnpm-'))
    try {
      const originalPnpm = `lockfileVersion: '6.0'
packages:
  /lodash@4.17.20:
    resolution: {integrity: sha512-xxx}
    dev: false
`
      await fs.writeFile(path.join(tmpDir, 'pnpm-lock.yaml'), originalPnpm, 'utf8')

      const isVulnBefore = await isVulnerablePackageInWorkspace(tmpDir, 'lodash', '4.17.20')
      assert.equal(isVulnBefore, true)

      const result = await upgradeDependency({
        workspacePath: tmpDir,
        packageName: 'lodash',
        targetVersion: '4.17.21',
      })

      assert.equal(result.packageManager, 'pnpm')
      assert.ok(result.diff.includes('-  /lodash@4.17.20:'))
      assert.ok(result.diff.includes('+  /lodash@4.17.21:'))

      const isVulnAfter = await isVulnerablePackageInWorkspace(tmpDir, 'lodash', '4.17.20')
      assert.equal(isVulnAfter, false)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('synthetic failure logs and PR title formatting', async () => {
    const vulnRepair: VulnerabilityRepair = {
      findingId: 'finding-1',
      packageName: 'lodash',
      installedVersion: '4.17.20',
      fixedVersion: '4.17.21',
      advisoryId: 'GHSA-p6mc-m468-83gw',
      cveAliases: ['CVE-2021-23337'],
      severity: 'high',
      targetBranch: 'main',
      targetSha: '1111111111111111111111111111111111111111',
    }

    const fakeWorkspace = {} as unknown as GitWorkspace
    const fakeGithub = {} as unknown as GitHubClient
    const provider = createGitHubGitProvider(
      {
        runId: 'run-1',
        owner: 'acme',
        name: 'app',
        installationId: 'inst-1',
        baseSha: '1111111111111111111111111111111111111111',
        vulnerabilityRepair: vulnRepair,
      },
      fakeWorkspace,
      fakeGithub,
    )

    const logs = await provider.getFailureLogs()
    assert.ok(logs.includes('Error: vulnerability in lodash'))
    assert.ok(logs.includes('Upgrade lodash to at least 4.17.21'))

    // PR title
    const failure = {
      firstError: logs,
      location: null,
      failingTests: [],
      excerpt: logs,
    }

    const title = buildPrTitle(failure, 'security')
    assert.equal(title, 'Security: bump lodash to 4.17.21')

    const body = buildPrBody({
      runId: 'run-1',
      failure,
      diagnostics: 'Advisory GHSA-p6mc-m468-83gw',
      plan: 'Upgrade lodash to 4.17.21',
      commands: ['pnpm test'],
      attemptNumber: 1,
      repository: { owner: 'acme', name: 'app', branch: 'main' },
      baseSha: '1111111111111111111111111111111111111111',
      kind: 'security',
    })

    assert.ok(body.includes('Security vulnerability detected'))
    assert.ok(body.includes('Security fixes always wait for human review.'))
  })

  it('initialState sets maxAttempts to 2 for security heals (SECURITY_MAX_ATTEMPTS)', () => {
    const vulnRepair: VulnerabilityRepair = {
      findingId: 'finding-1',
      packageName: 'lodash',
      installedVersion: '4.17.20',
      fixedVersion: '4.17.21',
      advisoryId: 'GHSA-p6mc-m468-83gw',
      cveAliases: [],
      severity: 'high',
      targetBranch: 'main',
      targetSha: '1111111111111111111111111111111111111111',
    }

    const state = initialState({
      runId: 'run-sec',
      baseSha: '1111111111111111111111111111111111111111',
      repositoryId: 'repo-1',
      owner: 'acme',
      name: 'app',
      defaultBranch: 'main',
      installationId: 'inst-1',
      kind: 'security',
      vulnerabilityRepair: vulnRepair,
    })

    assert.equal(state.kind, 'security')
    assert.equal(state.maxAttempts, 2)
  })

  it('syncGithub limits open PRs to at most 3 per repo and one per package', async () => {
    const queuedRuns: QueuedRunInput[] = []
    const findings: VulnerabilityCandidate[] = [
      {
        findingId: 'f-1',
        packageName: 'lodash',
        installedVersion: '4.17.20',
        fixedVersion: '4.17.21',
        advisoryId: 'GHSA-1',
        cveAliases: [],
        severity: 'high',
        scannedSha: '1111111111111111111111111111111111111111',
      },
      {
        findingId: 'f-2',
        packageName: 'lodash', // duplicate package
        installedVersion: '4.17.20',
        fixedVersion: '4.17.21',
        advisoryId: 'GHSA-2',
        cveAliases: [],
        severity: 'high',
        scannedSha: '1111111111111111111111111111111111111111',
      },
      {
        findingId: 'f-3',
        packageName: 'axios',
        installedVersion: '0.21.1',
        fixedVersion: '0.21.2',
        advisoryId: 'GHSA-3',
        cveAliases: [],
        severity: 'critical',
        scannedSha: '1111111111111111111111111111111111111111',
      },
      {
        findingId: 'f-4',
        packageName: 'semver',
        installedVersion: '7.5.1',
        fixedVersion: '7.5.2',
        advisoryId: 'GHSA-4',
        cveAliases: [],
        severity: 'high',
        scannedSha: '1111111111111111111111111111111111111111',
      },
      {
        findingId: 'f-5',
        packageName: 'debug',
        installedVersion: '2.6.8',
        fixedVersion: '2.6.9',
        advisoryId: 'GHSA-5',
        cveAliases: [],
        severity: 'high',
        scannedSha: '1111111111111111111111111111111111111111',
      },
    ]

    const openSecurityRunsCount = 0
    const fixingFindings = new Set<string>()
    // The store writes on its own connection: inside a transaction it cannot see the run the
    // transaction inserted, and its update fails the run_id foreign key.
    let inTransaction = false
    const markedInsideTransaction: string[] = []

    const fakeStore: SyncStore = {
      upsertInstallation: async () => 'inst-row-1',
      upsertRepository: async () => 'repo-row-1',
      createQueuedRun: async (input) => {
        queuedRuns.push(input)
        return input.runId
      },
      recordAudit: async () => {},
      transaction: async (cb) => {
        inTransaction = true
        try {
          return await cb({
            createQueuedRun: async (input) => {
              queuedRuns.push(input)
              return input.runId
            },
            recordAudit: async () => {},
          })
        } finally {
          inTransaction = false
        }
      },
      awaitingReview: async () => [],
      finishReview: async () => true,
      countOpenSecurityRuns: async () => openSecurityRunsCount,
      listFixableFindings: async () => findings,
      markFindingFixing: async (findingId) => {
        if (inTransaction) markedInsideTransaction.push(findingId)
        fixingFindings.add(findingId)
      },
    }

    const fakeGithub: SyncGitHub = {
      listInstallations: async () => [
        {
          id: 1,
          accountLogin: 'acme',
          accountType: 'Organization',
          accountId: 10,
          suspended: false,
          permissions: {},
        },
      ],
      listInstallationRepositories: async () => [
        { id: 101, owner: 'acme', name: 'eval', defaultBranch: 'main', archived: false },
      ],
      headWorkflowRuns: async () => null,
      pullRequestState: async () => ({
        merged: false,
        state: 'open',
        headRef: 'main',
        headSha: '1111111111111111111111111111111111111111',
        headRepoFullName: 'acme/eval',
        mergeable: null,
      }),
    }

    const report = await syncGithub(fakeGithub, fakeStore)

    // With 0 open runs, max 3 runs can be queued: lodash (f-1), axios (f-3), semver (f-4).
    // f-2 is skipped because lodash is already queued. f-5 is skipped because 3 limit reached.
    assert.equal(report.queued.length, 3)
    assert.equal(queuedRuns.length, 3)
    assert.equal(queuedRuns[0]?.vulnerabilityRepair?.packageName, 'lodash')
    assert.equal(queuedRuns[1]?.vulnerabilityRepair?.packageName, 'axios')
    assert.equal(queuedRuns[2]?.vulnerabilityRepair?.packageName, 'semver')
    assert.equal(fixingFindings.size, 3)
    assert.deepEqual(markedInsideTransaction, [], 'findings are marked after their run commits')
  })

  it('sandbox wrapper fails validation if vulnerable package is still in lockfile', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-sandbox-check-'))
    try {
      const lockfile = JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { lodash: '4.17.20' } },
          'node_modules/lodash': { version: '4.17.20' },
        },
      })
      await fs.writeFile(path.join(tmpDir, 'package-lock.json'), lockfile, 'utf8')

      // Mock inner sandbox
      let innerRan = false
      const innerValidation = {
        runValidation: async () => {
          innerRan = true
          return { verdict: 'pass' as const, commands: ['pnpm test'] }
        },
      }

      // Wrapped sandbox matching server/worker/providers.ts logic
      const vuln = {
        packageName: 'lodash',
        installedVersion: '4.17.20',
      }

      const wrappedSandbox = {
        async runValidation(_input?: unknown) {
          const isVuln = await isVulnerablePackageInWorkspace(
            tmpDir,
            vuln.packageName,
            vuln.installedVersion,
          )
          if (isVuln) {
            return {
              verdict: 'fail' as const,
              commands: ['check lockfile for vulnerable package'],
              output: `Package ${vuln.packageName} is still at vulnerable version ${vuln.installedVersion}`,
            }
          }
          return innerValidation.runValidation()
        },
      }

      // 1. With vulnerable version in lockfile
      const res1 = await wrappedSandbox.runValidation({ attemptNumber: 1 })
      assert.equal(res1.verdict, 'fail')
      assert.ok(res1.output?.includes('still at vulnerable version 4.17.20'))
      assert.equal(innerRan, false)

      // 2. Upgrade lockfile to 4.17.21
      const upgradedLock = JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { lodash: '4.17.21' } },
          'node_modules/lodash': { version: '4.17.21' },
        },
      })
      await fs.writeFile(path.join(tmpDir, 'package-lock.json'), upgradedLock, 'utf8')

      // 3. With upgraded version in lockfile
      const res2 = await wrappedSandbox.runValidation({ attemptNumber: 1 })
      assert.equal(res2.verdict, 'pass')
      assert.equal(innerRan, true)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
