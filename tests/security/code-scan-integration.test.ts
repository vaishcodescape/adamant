/**
 * Phase B — CWE-22 Scanner Integration tests.
 *
 * Covers:
 * - Code scanner is invoked when codeScan is available
 * - High-confidence findings are persisted via store.upsertCodeFinding()
 * - Medium-confidence findings are not persisted (diagnostic only)
 * - Missing optional codeScan preserves OSV behavior
 * - File count is capped (MAX_CODE_SCAN_FILES = 100) before content fetching
 * - Fetch concurrency is bounded (<= 10 concurrent fetches)
 * - Missing file contents (null) are handled safely without crashing
 * - Code scanning failure does not invalidate successful OSV results
 * - Correct repository installation ID and exact headSha are passed to GitHub methods
 * - securityScanStep correctly wires codeScan when GitHub client provides listFiles
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createMemorySecurityStore,
  scanRepository,
  securityScanStep,
  createGitHubCodeScan,
  type ScanDependencies,
  type ScanRepositoryInput,
} from '../../server/security/scan.ts'
import { type OsvQueryResult } from '../../server/security/osv.ts'
import { type Db } from '../../server/db/client.ts'
import { GitHubApiError, GitHubTreeTruncatedError } from '../../server/worker/github.ts'

const REPO_INPUT: ScanRepositoryInput = {
  repositoryId: 'repo-cwe22-1',
  installationId: 'inst-cwe22-1',
  owner: 'acme',
  name: 'eval',
  defaultBranch: 'main',
  headSha: 'cwe22-commit-sha-40chars'.padEnd(40, '0'),
}

const SAMPLE_LOCKFILE = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    '': { dependencies: { lodash: '4.17.20' } },
    'node_modules/lodash': { version: '4.17.20' },
  },
})

const MOCK_OSV_RESULT: OsvQueryResult = {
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
}

/** Vulnerable code snippet that triggers high-confidence CWE-22 pattern. */
const VULNERABLE_SOURCE_HIGH = `
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const BASE = '/var/www/static'

export async function serveStatic(ctx: any) {
  const filePath = path.join(BASE, ctx.query.name)
  const data = await fs.readFile(filePath, 'utf8')
  ctx.body = data
}
`.trimStart()

/** Medium-confidence pattern: path.join with req.params + startsWith (insufficient guard). */
const VULNERABLE_SOURCE_MEDIUM = `
import * as fs from 'node:fs'
import * as path from 'node:path'

const ROOT = '/var/www/files'

export async function download(req: any, res: any) {
  const target = path.join(ROOT, req.params.file)
  const abs = fs.realpathSync(target)
  if (!abs.startsWith(ROOT + path.sep)) {
    return res.status(403).send('Forbidden')
  }
  const data = await fs.readFile(abs, 'utf8')
  res.send(data)
}
`.trimStart()

/** Clean source file with no vulnerabilities. */
const CLEAN_SOURCE = `
export function add(a: number, b: number): number {
  return a + b
}
`

describe('Phase B — CWE-22 Scanner Integration', () => {
  it('invokes code scanner when codeScan is available and persists high-confidence findings', async () => {
    const store = createMemorySecurityStore()
    const files: Record<string, string> = {
      'package-lock.json': SAMPLE_LOCKFILE,
      'src/server.ts': VULNERABLE_SOURCE_HIGH,
      'src/clean.ts': CLEAN_SOURCE,
    }

    let listFilesCalledWith: unknown = null
    const contentsFetchedFor: string[] = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async (input) => {
          listFilesCalledWith = input
          return Object.keys(files)
        },
        getFileContents: async ({ path }) => {
          contentsFetchedFor.push(path)
          return files[path] ?? null
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(result.status, 'complete')
    // 1 OSV finding + 1 high-confidence code finding
    assert.equal(result.newFindings, 2)
    assert.equal(store.findings.size, 2)

    // Verify GitHub method arguments
    assert.deepEqual(listFilesCalledWith, {
      installationId: REPO_INPUT.installationId,
      owner: REPO_INPUT.owner,
      name: REPO_INPUT.name,
      ref: REPO_INPUT.headSha,
    })

    // Verify the high-confidence code finding in store
    const codeFinding = await store.findCodeFinding(
      REPO_INPUT.repositoryId,
      'CWE-22',
      'src/server.ts',
      7,
    )
    assert.ok(codeFinding, 'Code finding must be persisted in store')
    assert.equal(codeFinding.cweId, 'CWE-22')
    assert.equal(codeFinding.packageName, 'src/server.ts')
    assert.equal(codeFinding.advisoryId, 'CWE-22:src/server.ts:7')
    assert.equal(codeFinding.severity, 'high')
    assert.equal(codeFinding.status, 'open')
    assert.equal(codeFinding.scannedSha, REPO_INPUT.headSha)
  })

  it('does not persist medium-confidence findings but logs them for diagnostics', async () => {
    const store = createMemorySecurityStore()
    const files: Record<string, string> = {
      'package-lock.json': SAMPLE_LOCKFILE,
      'src/medium.ts': VULNERABLE_SOURCE_MEDIUM,
    }

    const loggedDebug: Array<{ msg: string; meta?: Record<string, unknown> | undefined }> = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => ['src/medium.ts'],
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      logger: {
        debug: (msg, meta) => {
          loggedDebug.push({ msg, meta })
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(result.status, 'complete')
    // Only the OSV finding was created, not the medium code finding
    assert.equal(result.newFindings, 1)
    assert.equal(store.findings.size, 1)

    const codeFinding = await store.findCodeFinding(
      REPO_INPUT.repositoryId,
      'CWE-22',
      'src/medium.ts',
      6,
    )
    assert.equal(codeFinding, null, 'Medium-confidence finding must not be persisted in store')

    // Confirm diagnostic log occurred
    const mediumLog = loggedDebug.find((l) => l.msg.includes('medium-confidence'))
    assert.ok(mediumLog, 'Medium confidence finding must be logged to debug')
    assert.equal(mediumLog.meta?.file, 'src/medium.ts')
  })

  it('missing optional codeScan preserves OSV behavior completely', async () => {
    const store = createMemorySecurityStore()
    const files: Record<string, string> = {
      'package-lock.json': SAMPLE_LOCKFILE,
      'src/server.ts': VULNERABLE_SOURCE_HIGH,
    }

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      // codeScan intentionally omitted
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(result.status, 'complete')
    assert.equal(result.newFindings, 1)
    assert.equal(store.findings.size, 1)
    const [finding] = store.findings.values()
    assert.equal(finding?.packageName, 'lodash')
    assert.equal(finding?.cweId, undefined)
  })

  it('caps file count to MAX_CODE_SCAN_FILES (100) before content fetching', async () => {
    const store = createMemorySecurityStore()
    // Generate 150 TypeScript files
    const fileList: string[] = []
    const files: Record<string, string> = {
      'package-lock.json': SAMPLE_LOCKFILE,
    }
    for (let i = 1; i <= 150; i++) {
      const p = `src/file_${i.toString().padStart(3, '0')}.ts`
      fileList.push(p)
      files[p] = CLEAN_SOURCE
    }

    const fetchedFiles: string[] = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => fileList,
        getFileContents: async ({ path }) => {
          fetchedFiles.push(path)
          return files[path] ?? null
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(
      result.status,
      'incomplete',
      'Should be incomplete because files beyond cap were skipped',
    )
    assert.equal(fetchedFiles.length, 100, 'Must not fetch more than 100 files')
  })

  it('bounds file fetch concurrency to at most 10 concurrent requests', async () => {
    const store = createMemorySecurityStore()
    const fileList: string[] = []
    for (let i = 1; i <= 30; i++) {
      fileList.push(`src/batch_${i}.ts`)
    }

    let activeFetches = 0
    let peakConcurrency = 0

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => fileList,
        getFileContents: async () => {
          activeFetches++
          if (activeFetches > peakConcurrency) {
            peakConcurrency = activeFetches
          }
          // Simulate slight asynchronous I/O delay
          await new Promise((resolve) => setTimeout(resolve, 5))
          activeFetches--
          return CLEAN_SOURCE
        },
      },
    }

    await scanRepository(REPO_INPUT, deps)

    assert.ok(peakConcurrency <= 10, `Peak concurrency was ${peakConcurrency}, expected <= 10`)
    assert.ok(peakConcurrency > 1, `Expected concurrent fetching, but peak was ${peakConcurrency}`)
  })

  it('handles missing file contents (null) safely without failing the scan', async () => {
    const store = createMemorySecurityStore()
    const files: Record<string, string | null> = {
      'package-lock.json': SAMPLE_LOCKFILE,
      'src/exists.ts': VULNERABLE_SOURCE_HIGH,
      'src/ghost.ts': null, // Missing on GitHub (404)
    }

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async ({ path }) => files[path] ?? null,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => ['src/exists.ts', 'src/ghost.ts'],
        getFileContents: async ({ path }) => files[path] ?? null,
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    // The scan completes (marked incomplete due to missing file), but doesn't throw
    assert.equal(result.status, 'incomplete')
    assert.equal(store.findings.size, 2) // 1 OSV + 1 code finding from src/exists.ts
    const codeFinding = await store.findCodeFinding(
      REPO_INPUT.repositoryId,
      'CWE-22',
      'src/exists.ts',
      7,
    )
    assert.ok(codeFinding, 'Valid source file was still scanned and finding persisted')
  })

  it('code scanning failure does not invalidate successful OSV results', async () => {
    const store = createMemorySecurityStore()
    const loggedErrors: Array<{ msg: string; meta?: Record<string, unknown> | undefined }> = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => {
          throw new Error('GitHub Trees API rate limit exceeded')
        },
        getFileContents: async () => null,
      },
      logger: {
        error: (msg, meta) => {
          loggedErrors.push({ msg, meta })
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    // OSV finding was persisted and preserved
    assert.equal(result.newFindings, 1)
    assert.equal(store.findings.size, 1)
    const [osvFinding] = store.findings.values()
    assert.equal(osvFinding?.packageName, 'lodash')

    // Overall status reflects incomplete due to code scan failure
    assert.equal(result.status, 'incomplete')
    assert.match(result.error ?? '', /GitHub Trees API rate limit exceeded/)
    assert.equal(loggedErrors.length, 1)
    assert.match(loggedErrors[0]?.msg ?? '', /CWE-22 code scanning failed/)
  })

  it('passes repository installation ID and exact headSha to GitHub methods', async () => {
    const store = createMemorySecurityStore()
    const calls: Array<{ method: string; input: Record<string, unknown> }> = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async (input) => {
          calls.push({ method: 'listFiles', input })
          return ['src/app.ts']
        },
        getFileContents: async (input) => {
          calls.push({ method: 'getFileContents', input })
          return CLEAN_SOURCE
        },
      },
    }

    await scanRepository(REPO_INPUT, deps)

    const listCall = calls.find((c) => c.method === 'listFiles')
    assert.ok(listCall)
    assert.equal(listCall.input.installationId, REPO_INPUT.installationId)
    assert.equal(listCall.input.ref, REPO_INPUT.headSha)

    const getCall = calls.find((c) => c.method === 'getFileContents')
    assert.ok(getCall)
    assert.equal(getCall.input.installationId, REPO_INPUT.installationId)
    assert.equal(getCall.input.ref, REPO_INPUT.headSha)
  })

  it('createGitHubCodeScan wires listFiles and getFileContents from GitHubClient', () => {
    const fakeGithub = {
      listFiles: async () => ['a.ts'],
      getFileContents: async () => 'code',
    }

    const codeScan = createGitHubCodeScan(fakeGithub)
    assert.ok(codeScan)
    assert.equal(typeof codeScan.listFiles, 'function')
    assert.equal(typeof codeScan.getFileContents, 'function')

    const missingGithub = {
      getFileContents: async () => 'code',
    }
    assert.equal(createGitHubCodeScan(missingGithub), undefined)
  })

  it('securityScanStep automatically derives codeScan from github if not explicitly passed', async () => {
    const store = createMemorySecurityStore()
    let codeScanRan = false

    const fakeDb = {
      insert: () => ({
        values: () => ({
          onConflictDoUpdate: async () => undefined,
        }),
      }),
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: () => ({
              limit: () =>
                Promise.resolve([
                  {
                    id: 'repo-1',
                    githubInstallationId: 4242,
                    owner: 'acme',
                    name: 'eval',
                    defaultBranch: 'main',
                  },
                ]),
            }),
          }),
        }),
      }),
    } as unknown as Db

    const fakeLogger = {
      info: () => {},
      debug: () => {},
      error: () => {},
    }

    await securityScanStep(
      { repositoryId: 'repo-1' },
      { logger: fakeLogger },
      {
        db: fakeDb,
        store,
        github: {
          branchHead: async () => 'sha-1234',
          getFileContents: async () => SAMPLE_LOCKFILE,
          listFiles: async () => {
            codeScanRan = true
            return []
          },
        },
      },
    )

    assert.equal(
      codeScanRan,
      true,
      'securityScanStep must automatically run code scan when github.listFiles is present',
    )
  })

  it('production scan without codeScan dependency marks result incomplete and preserves OSV findings', async () => {
    const store = createMemorySecurityStore()
    const loggedWarnings: Array<{ msg: string; meta?: Record<string, unknown> | undefined }> = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      requireCodeScan: true, // Emulates production worker requirement
      logger: {
        warn: (msg, meta) => {
          loggedWarnings.push({ msg, meta })
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(
      result.status,
      'incomplete',
      'Must be marked incomplete if required codeScan is missing',
    )
    assert.equal(result.codeScanStatus, 'missing')
    assert.equal(result.reason, 'code_scan_missing')
    // OSV finding was still created and preserved
    assert.equal(result.newFindings, 1)
    assert.equal(store.findings.size, 1)
    const [finding] = store.findings.values()
    assert.equal(finding?.packageName, 'lodash')

    assert.equal(loggedWarnings.length, 1)
    assert.match(loggedWarnings[0]?.msg ?? '', /codeScan dependency was not provided/)
  })

  it('intentionally disabled codeScan completes with codeScanStatus: disabled and preserves OSV findings', async () => {
    const store = createMemorySecurityStore()
    const loggedInfo: Array<{ msg: string; meta?: Record<string, unknown> | undefined }> = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      disableCodeScan: true,
      logger: {
        info: (msg, meta) => {
          loggedInfo.push({ msg, meta })
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(result.status, 'complete', 'Intentionally disabled scanner does not fail the scan')
    assert.equal(result.codeScanStatus, 'disabled')
    assert.equal(result.newFindings, 1)
    assert.equal(store.findings.size, 1)

    const disabledLog = loggedInfo.find((l) => l.msg.includes('intentionally disabled'))
    assert.ok(disabledLog, 'Must log info that code scan was intentionally disabled')
  })

  it('truncated GitHub tree response results in incomplete scan and preserves OSV findings', async () => {
    const store = createMemorySecurityStore()
    const loggedErrors: Array<{ msg: string; meta?: Record<string, unknown> | undefined }> = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => {
          throw new GitHubTreeTruncatedError('GitHub tree for acme/eval at sha was truncated')
        },
        getFileContents: async () => null,
      },
      logger: {
        error: (msg, meta) => {
          loggedErrors.push({ msg, meta })
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(
      result.status,
      'incomplete',
      'Truncated tree scan must never be reported as complete',
    )
    assert.equal(result.codeScanStatus, 'scanner_error')
    assert.match(result.error ?? '', /was truncated/)
    // OSV findings preserved
    assert.equal(result.newFindings, 1)
    assert.equal(store.findings.size, 1)

    assert.equal(loggedErrors.length, 1)
    assert.match(loggedErrors[0]?.msg ?? '', /CWE-22 code scanning failed/)
  })

  it('GitHub 404 error during code scan results in incomplete scan and preserves OSV findings', async () => {
    const store = createMemorySecurityStore()
    const loggedErrors: Array<{ msg: string; meta?: Record<string, unknown> | undefined }> = []

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => {
          throw new GitHubApiError(404, 'GitHub GET /repos/acme/eval/git/trees/sha failed: 404')
        },
        getFileContents: async () => null,
      },
      logger: {
        error: (msg, meta) => {
          loggedErrors.push({ msg, meta })
        },
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(
      result.status,
      'incomplete',
      'HTTP 404 must not silently become an empty successful scan',
    )
    assert.equal(result.codeScanStatus, 'scanner_error')
    assert.match(result.error ?? '', /failed: 404/)
    // OSV findings preserved
    assert.equal(result.newFindings, 1)
    assert.equal(store.findings.size, 1)

    assert.equal(loggedErrors.length, 1)
    assert.match(loggedErrors[0]?.msg ?? '', /CWE-22 code scanning failed/)
  })

  it('genuinely empty repository (empty tree array) results in complete scan with 0 code findings', async () => {
    const store = createMemorySecurityStore()

    const deps: ScanDependencies = {
      store,
      github: {
        branchHead: async () => REPO_INPUT.headSha ?? null,
        getFileContents: async () => SAMPLE_LOCKFILE,
      },
      queryOsv: async () => MOCK_OSV_RESULT,
      codeScan: {
        listFiles: async () => [], // Genuinely empty repository tree (HTTP 200 with tree: [])
        getFileContents: async () => null,
      },
    }

    const result = await scanRepository(REPO_INPUT, deps)

    assert.equal(result.status, 'complete')
    assert.equal(result.codeScanStatus, 'complete')
    assert.equal(result.newFindings, 1) // 1 OSV finding, 0 code findings
    assert.equal(store.findings.size, 1)
    const [finding] = store.findings.values()
    assert.equal(finding?.packageName, 'lodash')
  })
})
