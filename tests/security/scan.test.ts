import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createMemorySecurityStore,
  scanRepository,
  securityScanStep,
  type ScanDependencies,
} from '../../server/security/scan.ts'
import { type OsvQueryResult } from '../../server/security/osv.ts'
import { type Db } from '../../server/db/client.ts'

describe('Security scan: findings and idempotency', () => {
  const repoInput = {
    repositoryId: 'repo-1',
    installationId: 'inst-1',
    owner: 'acme',
    name: 'eval',
    defaultBranch: 'main',
  }

  const sampleLockfileVulnerable = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': {
        dependencies: { lodash: '4.17.20' },
      },
      'node_modules/lodash': {
        version: '4.17.20',
      },
    },
  })

  const sampleLockfileFixed = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': {
        dependencies: { lodash: '4.17.21' },
      },
      'node_modules/lodash': {
        version: '4.17.21',
      },
    },
  })

  it('scans a repository and creates open findings for vulnerabilities', async () => {
    const store = createMemorySecurityStore()
    const files: Record<string, string> = {
      'package-lock.json': sampleLockfileVulnerable,
    }

    const mockQueryOsv = async (): Promise<OsvQueryResult> => ({
      status: 'complete',
      findings: [
        {
          advisoryId: 'GHSA-p6mc-m468-83gw',
          cveAliases: ['CVE-2021-23337'],
          packageName: 'lodash',
          installedVersion: '4.17.20',
          severity: 'high',
          summary: 'Prototype pollution in lodash',
          fixedVersion: '4.17.21',
        },
      ],
    })

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => 'commit-sha-1',
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      queryOsv: mockQueryOsv,
    }

    const result = await scanRepository(repoInput, deps)

    assert.equal(result.status, 'complete')
    assert.equal(result.newFindings, 1)
    assert.equal(result.updatedFindings, 0)
    assert.equal(result.fixedFindings, 0)
    assert.equal(store.findings.size, 1)

    const [finding] = store.findings.values()
    assert.ok(finding)
    assert.equal(finding.packageName, 'lodash')
    assert.equal(finding.installedVersion, '4.17.20')
    assert.equal(finding.advisoryId, 'GHSA-p6mc-m468-83gw')
    assert.deepEqual(finding.cveAliases, ['CVE-2021-23337'])
    assert.equal(finding.severity, 'high')
    assert.equal(finding.status, 'open')
    assert.equal(finding.fixedVersion, '4.17.21')
    assert.equal(finding.scannedSha, 'commit-sha-1')
  })

  it('proves scanning the same commit twice changes nothing (idempotency)', async () => {
    const store = createMemorySecurityStore()
    const files: Record<string, string> = {
      'package-lock.json': sampleLockfileVulnerable,
    }

    const mockQueryOsv = async (): Promise<OsvQueryResult> => ({
      status: 'complete',
      findings: [
        {
          advisoryId: 'GHSA-p6mc-m468-83gw',
          cveAliases: ['CVE-2021-23337'],
          packageName: 'lodash',
          installedVersion: '4.17.20',
          severity: 'high',
          summary: 'Prototype pollution in lodash',
          fixedVersion: '4.17.21',
        },
      ],
    })

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => 'commit-sha-1',
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      queryOsv: mockQueryOsv,
    }

    // First scan on commit-sha-1
    const firstScan = await scanRepository(repoInput, deps)
    assert.equal(firstScan.newFindings, 1)
    assert.equal(firstScan.updatedFindings, 0)
    assert.equal(firstScan.fixedFindings, 0)

    const [rowBefore] = store.findings.values()
    assert.ok(rowBefore)
    const rowSnapshot = JSON.stringify(rowBefore)

    // Second scan on identical commit-sha-1
    const secondScan = await scanRepository(repoInput, deps)
    assert.equal(secondScan.status, 'complete')
    assert.equal(secondScan.newFindings, 0)
    assert.equal(secondScan.updatedFindings, 0)
    assert.equal(secondScan.fixedFindings, 0)
    assert.equal(store.findings.size, 1)

    const [rowAfter] = store.findings.values()
    assert.ok(rowAfter)
    assert.equal(JSON.stringify(rowAfter), rowSnapshot)
  })

  it('marks findings as fixed when the package is upgraded in a subsequent commit', async () => {
    const store = createMemorySecurityStore()
    let currentCommit = 'commit-sha-1'
    let currentLockfile = sampleLockfileVulnerable
    let currentFindings = [
      {
        advisoryId: 'GHSA-p6mc-m468-83gw',
        cveAliases: ['CVE-2021-23337'],
        packageName: 'lodash',
        installedVersion: '4.17.20',
        severity: 'high' as const,
        summary: 'Prototype pollution in lodash',
        fixedVersion: '4.17.21',
      },
    ]

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => currentCommit,
        getFileContents: async ({ path }) =>
          path === 'package-lock.json' ? currentLockfile : null,
      },
      queryOsv: async () => ({
        status: 'complete',
        findings: currentFindings,
      }),
    }

    // Scan commit 1
    await scanRepository(repoInput, deps)
    const [row1] = store.findings.values()
    assert.ok(row1)
    assert.equal(row1.status, 'open')

    // Commit 2 upgrades lodash to 4.17.21 (no longer vulnerable)
    currentCommit = 'commit-sha-2'
    currentLockfile = sampleLockfileFixed
    currentFindings = []

    const upgradeScan = await scanRepository(repoInput, deps)
    assert.equal(upgradeScan.status, 'complete')
    assert.equal(upgradeScan.newFindings, 0)
    assert.equal(upgradeScan.updatedFindings, 0)
    assert.equal(upgradeScan.fixedFindings, 1)

    const [row2] = store.findings.values()
    assert.ok(row2)
    assert.equal(row2.status, 'fixed')
  })

  it('skips scan when no lockfile exists in repository', async () => {
    const store = createMemorySecurityStore()
    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => 'commit-sha-1',
        getFileContents: async () => null,
      },
    }

    const result = await scanRepository(repoInput, deps)
    assert.equal(result.status, 'complete')
    assert.equal(result.reason, 'no_lockfile')
  })

  it('skips scan when no default branch head exists', async () => {
    const store = createMemorySecurityStore()
    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => null,
      },
    }

    const result = await scanRepository(repoInput, deps)
    assert.equal(result.status, 'skipped')
    assert.equal(result.reason, 'no_head')
  })

  it('returns incomplete when OSV fails', async () => {
    const store = createMemorySecurityStore()
    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => 'commit-sha-1',
        getFileContents: async () => sampleLockfileVulnerable,
      },
      queryOsv: async () => ({
        status: 'incomplete',
        error: 'OSV rate limited',
        findings: [],
      }),
    }

    const result = await scanRepository(repoInput, deps)
    assert.equal(result.status, 'incomplete')
    assert.equal(result.error, 'OSV rate limited')
  })

  it('securityScanStep executes scan for single repository', async () => {
    const store = createMemorySecurityStore()
    const logged: Array<{ msg: string; meta?: Record<string, unknown> | undefined }> = []
    const fakeLogger = {
      info: (msg: string, meta?: Record<string, unknown> | undefined) => {
        logged.push({ msg, meta })
      },
    }

    const fakeDb = {
      insert: () => ({
        values: () => ({
          onConflictDoUpdate: async () => undefined,
        }),
      }),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve([
                {
                  id: 'repo-1',
                  installationId: 'inst-1',
                  owner: 'acme',
                  name: 'eval',
                  defaultBranch: 'main',
                },
              ]),
          }),
        }),
      }),
    } as unknown as Db

    await securityScanStep(
      { repositoryId: 'repo-1' },
      { logger: fakeLogger },
      {
        db: fakeDb,
        store,
        github: {
          branchHead: async () => 'commit-sha-1',
          getFileContents: async () => sampleLockfileVulnerable,
        },
      },
    )

    assert.equal(logged.length, 1)
    assert.equal(logged[0]?.msg, 'security scan completed for repository')
  })
})

describe('scan status', () => {
  const repoInput = {
    repositoryId: 'repo-1',
    installationId: 'inst-1',
    owner: 'acme',
    name: 'eval',
    defaultBranch: 'main',
  }

  it('finishes a clean scan with no lockfile and still scans source', async () => {
    const marks: string[] = []
    let listed = false
    const result = await scanRepository(repoInput, {
      store: createMemorySecurityStore(),
      github: {
        branchHead: async () => 'commit-sha-1',
        getFileContents: async () => null,
      },
      codeScan: {
        listFiles: async () => {
          listed = true
          return ['docs/readme.ts', 'server/app.ts', 'src/util.test.ts']
        },
        getFileContents: async () => 'const path = "fixed"\n',
      },
      scans: {
        mark: async (update) => {
          marks.push(update.status)
        },
      },
    })
    assert.equal(listed, true)
    assert.equal(result.status, 'complete')
    assert.equal(result.newFindings, 0)
    assert.deepEqual(marks, ['running', 'complete'])
  })

  it('keeps an incomplete OSV result and still runs the source pass', async () => {
    let listed = false
    const marks: string[] = []
    const result = await scanRepository(repoInput, {
      store: createMemorySecurityStore(),
      github: {
        branchHead: async () => 'commit-sha-1',
        getFileContents: async (file) =>
          file.path === 'package-lock.json'
            ? JSON.stringify({
                lockfileVersion: 3,
                packages: {
                  '': { dependencies: { lodash: '4.17.20' } },
                  'node_modules/lodash': { version: '4.17.20' },
                },
              })
            : null,
      },
      queryOsv: async () => ({
        status: 'incomplete',
        error: 'OSV rate limited',
        findings: [],
      }),
      codeScan: {
        listFiles: async () => {
          listed = true
          return []
        },
        getFileContents: async () => null,
      },
      scans: {
        mark: async (update) => {
          marks.push(update.status)
        },
      },
    })
    assert.equal(listed, true)
    assert.equal(result.status, 'incomplete')
    assert.equal(result.error, 'OSV rate limited')
    assert.deepEqual(marks, ['running', 'incomplete'])
  })
})
